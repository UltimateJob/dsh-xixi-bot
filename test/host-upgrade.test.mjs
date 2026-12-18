import assert from 'node:assert/strict'
import test from 'node:test'
import { MANAGED_TOOL_NAMES } from '../src/host/constants.js'
import { installUpgrade } from '../src/host/upgrade.js'
import { apply } from '../tools.js'

const marker = 'personal_bot_capabilities'
const six = [...MANAGED_TOOL_NAMES]
const current = [...six, marker, 'personal_bot_cloud', 'personal_bot_agenda']
const tools = names => names.map(name => ({ name }))

function fixture({ old = six, actual = current, legacy = false } = {}) {
  let header = { tools: tools(old) }
  let history = { tools: tools(old), updates: [] }
  const agent = {
    id: 'registered',
    session: {
      requestHeader: () => header,
      toolHistory: () => history,
      append: () => assert.fail('must not write to history'),
    },
    followup: () => assert.fail('must not send a message'),
  }
  const decision = Object.freeze({
    kind: 'enter', messages: Object.freeze([{ id: 'original' }]), futureField: 'preserved',
  })
  let check
  const lookups = []
  const registry = legacy ? {
    get(name, scope) {
      lookups.push(scope)
      return actual.includes(name) ? { name } : undefined
    },
  } : {
    getAll(scope) {
      lookups.push(scope)
      return tools(actual)
    },
  }
  const ctx = {
    tools: registry,
    on(name, callback) {
      assert.equal(name, 'agent/pre-step')
      check = callback
    },
  }
  installUpgrade(ctx, { isRegisteredBot: candidate => candidate === agent })
  return {
    agent, decision, registry, lookups,
    run: (options, next) => check({ agent, ...options }, next ?? (async () => decision)),
    commit(names) {
      header = { tools: tools(names) }
      history = { tools: tools(names), updates: [] }
    },
    deferred(names) {
      history = { tools: tools(old.filter(name => !names.includes(name))), updates: [{ additions: tools(names) }] }
    },
  }
}

test('a six-tool session gets one fresh series without changing its input or later decisions', async () => {
  for (const legacy of [false, true]) {
    const f = fixture({ legacy })
    const result = await f.run()
    assert.deepEqual(result, { ...f.decision, startsRequestSeries: true })
    assert.equal(result.messages, f.decision.messages)
    assert.ok(f.lookups.length)
    assert.ok(f.lookups.every(scope => scope === f.agent))
    f.commit(current)
    assert.equal(await f.run(), f.decision)
  }
})

test('a current header with deferred first-party additions refreshes, unlike unrelated tool churn', async () => {
  for (const name of [marker, 'personal_bot_agenda', 'personal_bot_cloud']) {
    const f = fixture({ old: current })
    f.deferred([name])
    assert.equal((await f.run()).startsRequestSeries, true)
    f.commit(current)
    assert.equal(await f.run(), f.decision)
  }
  const other = fixture({ old: [...current, 'mcp__remote__extra'], actual: [...current, 'new_tool'] })
  other.deferred(['mcp__remote__extra'])
  assert.equal(await other.run(), other.decision)
})

test('no upgrade for new, foreign, restricted or already-current sessions', async () => {
  const f = fixture()
  assert.equal(await f.run({ agent: {} }), f.decision)
  assert.equal(f.lookups.length, 0)
  for (const toolStep of [{ agent: f.agent, declarations: tools(six) }, { agent: {}, declarations: tools(current) }]) {
    assert.equal(await f.run({ toolStep }), f.decision)
  }
  f.agent.session.requestHeader = () => undefined
  assert.equal(await f.run(), f.decision)
  assert.equal(f.lookups.length, 0)
  for (const actual of [[], six, ['run_code'], ['personal_bot_cloud']]) {
    const restricted = fixture({ actual })
    assert.equal(await restricted.run(), restricted.decision)
  }
  const limited = fixture({ old: current, actual: [...six, marker] })
  limited.deferred(['personal_bot_cloud'])
  assert.equal(await limited.run(), limited.decision)
})

test('host rejection, cancellation, existing series and downstream errors retain their original semantics', async () => {
  const f = fixture()
  for (const decision of [{ kind: 'reject' }, { ...f.decision, startsRequestSeries: true }]) {
    assert.equal(await f.run({}, async () => decision), decision)
  }
  assert.equal(await f.run({ signal: AbortSignal.abort() }), f.decision)
  await assert.rejects(f.run({}, async () => { throw new Error('host rejected') }), /host rejected/)
  assert.equal(f.lookups.length, 0)
})

test('missing legacy APIs and transient failures do not break the turn or mark a failed upgrade complete', async () => {
  assert.equal(installUpgrade({}, {}), undefined)
  const f = fixture()
  const getAll = f.registry.getAll
  f.registry.getAll = () => { throw new Error('registry offline') }
  assert.equal(await f.run(), f.decision)
  f.registry.getAll = getAll
  assert.equal((await f.run()).startsRequestSeries, true)
  f.commit(current)
  delete f.agent.session.toolHistory
  assert.equal(await f.run(), f.decision)
  f.agent.session.requestHeader = () => { throw new Error('projection not ready') }
  assert.equal(await f.run(), f.decision)
})

test('the actual preset contributes the migration hook alongside its scoped definitions', async () => {
  let onStep
  const definitions = []
  const agent = { session: { requestHeader: () => ({ tools: tools(six) }) } }
  apply({
    tools: {
      register: definition => definitions.push(definition),
      getAll: scope => scope === agent ? definitions : [],
    },
    personalBot: { isRegisteredBot: candidate => candidate === agent },
    on: (event, callback) => { if (event === 'agent/pre-step') onStep = callback },
  })
  assert.ok(definitions.find(tool => tool.name === marker))
  const decision = { kind: 'enter', messages: [] }
  assert.deepEqual(await onStep({ agent }, async () => decision), { ...decision, startsRequestSeries: true })
  agent.session.requestHeader = () => ({ tools: definitions })
  assert.equal(await onStep({ agent }, async () => decision), decision)
})

test('an old agenda schema refreshes only when the scoped declaration supports topic reads', async () => {
  const f = fixture({ old: current })
  const agenda = 'personal_bot_agenda'
  const declarations = topic => tools(current).map(tool => tool.name === agenda ? {
    ...tool, parameters: { properties: { operation: {}, ...(topic ? { topic: {} } : {}) } },
  } : tool)
  f.agent.session.requestHeader = () => ({ tools: declarations(false) })
  const step = topic => f.run({ toolStep: { agent: f.agent, declarations: declarations(topic) } })
  assert.equal(await step(false), f.decision)
  assert.equal((await step(true)).startsRequestSeries, true)
  f.agent.session.requestHeader = () => ({ tools: declarations(true) })
  assert.equal(await step(true), f.decision)
})

test('progress and present appear on upgrade without repeated declaration resets', async () => {
  const f = fixture({ old: current, actual: [...current, 'present'] })
  assert.equal((await f.run()).startsRequestSeries, true)
  const schema = values => tools([...current, 'present']).map(tool => tool.name !== 'personal_bot_agenda' ? tool : {
    ...tool, parameters: { properties: { operation: { enum: values }, topic: {} } },
  })
  const live = schema(['read', 'propose', 'progress'])
  const run = () => f.run({ toolStep: { agent: f.agent, declarations: live } })
  f.agent.session.requestHeader = () => ({ tools: schema(['read', 'propose']) })
  assert.equal((await run()).startsRequestSeries, true)
  f.agent.session.requestHeader = () => ({ tools: live })
  assert.equal(await run(), f.decision)
})

test('existing progress tools are refreshed once for project-specific lookup', async () => {
  const f = fixture({ old: current })
  const schema = extras => tools(current).map(tool => tool.name !== 'personal_bot_agenda' ? tool : {
    ...tool, parameters: { properties: { operation: { enum: ['read', 'progress'] }, topic: {}, ...extras } },
  })
  const live = schema({ project: {} })
  const run = () => f.run({ toolStep: { agent: f.agent, declarations: live } })
  f.agent.session.requestHeader = () => ({ tools: schema({}) })
  assert.equal((await run()).startsRequestSeries, true)
  f.agent.session.requestHeader = () => ({ tools: live })
  assert.equal(await run(), f.decision)
})

test('a prior cloud tool schema refreshes once when right click becomes available', async () => {
  const f = fixture({ old: current })
  const schema = values => tools(current).map(tool => tool.name !== 'personal_bot_cloud' ? tool : {
    ...tool, parameters: { properties: { type: { enum: values } } },
  })
  const live = schema(['observe', 'click', 'right_click'])
  const run = () => f.run({ toolStep: { agent: f.agent, declarations: live } })
  f.agent.session.requestHeader = () => ({ tools: schema(['observe', 'click']) })
  assert.equal((await run()).startsRequestSeries, true)
  f.agent.session.requestHeader = () => ({ tools: live })
  assert.equal(await run(), f.decision)
})
