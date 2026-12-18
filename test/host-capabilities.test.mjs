import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PersonalBotService } from '../src/host/service.js'
import { apply } from '../tools.js'

const secret = 'sensitive-marker'
const ip = '192.0.2.35'
const catalog = (names, incomplete) => ({ type: 'user/message', data: {
  source: { kind: 'skill-catalog', incomplete, entries: names.map(name => ({ name, description: secret })) },
} })
const tools = names => names.map(name => ({ name, description: secret }))
const owner = () => ({
  preferences: secret, autoMemory: false, recentMemory: { text: secret },
  memories: [{ text: secret }, { text: secret }], takeover: true,
  cloud: { host: ip, user: secret, key: secret, port: 22 },
  plans: [{ enabled: false, last: 'draft', text: secret }, { enabled: true, last: 'waiting', text: secret }],
})

function fixture(rawConfig) {
  const events = [catalog(['old'], false), catalog([secret, 'visible'], true), catalog(['compacted'], false)]
  const session = { id: 'bot', header: { agentPreset: 'personal-bot' },
    surface: { nodes: [0, 1] }, eventAt: seq => events[seq] }
  const agent = { session, id: session.id }
  const names = [
    'personal_bot_create_workspace', 'personal_bot_workspaces', 'personal_bot_send',
    'personal_bot_agenda', 'personal_bot_cloud', 'personal_bot_capabilities',
    'pb_github_list_issues', 'pb_feishu_list_chats', 'bash', 'read', 'edit', 'grep',
    'web_fetch', 'web_search', 'job_list', 'subagent', 'todo_write', 'present', 'skill',
    'mcp__' + secret + '__operation', 'mcp__' + secret + '__load_tools', 'read_mcp_resource',
  ]
  const personal = new Map([['owner', owner()]])
  const connectors = new Map([
    ['github', { config: { apiBase: ip, token: secret }, message: secret, status: 'ok' }],
    ['email', { config: { account: secret }, message: secret, status: 'error' }],
    ['wecom', { config: { account: secret }, status: secret }],
  ])
  const ctx = { get: name => name === 'llm' ? { prepareCall() {} } : undefined, tools: { getAll: scope => scope === agent ? tools(names) : tools(['wrong_scope']) },
    agents: new Map([[agent.id, agent]]) }
  const service = new PersonalBotService({
    ctx, personal, connectors, rawConfig, tasks: new Map(), bots: new Map([['default', { sessionId: agent.id }]]),
  })
  service.cloud.run = () => assert.fail('Introspection must not open an SSH connection')
  const definitions = new Map()
  let context
  apply({ personalBot: service, tools: { register: tool => definitions.set(tool.name, tool) },
    inject: (dependencies, mount) => {
      assert.deepEqual(dependencies, ['systemPrompt'])
      mount({ systemPrompt: { context: provider => { context = provider } } })
    },
  })
  const read = (caller = agent, toolStep) => definitions.get('personal_bot_capabilities').execute({}, { agent: caller, toolStep })
  const hint = (overrides = {}) => context.text({ agent, session, scope: agent, ...overrides })
  return { service, ctx, personal, connectors, agent, session, read, names, hint, definitions }
}

function assertPrivate(value) {
  assert.ok(!JSON.stringify(value).includes(secret))
  assert.ok(!JSON.stringify(value).includes(ip))
}

test('runtime inspection is scoped, aggregate-only and does not probe a configured computer', async () => {
  const { read, agent, definitions, hint, service, personal, connectors } = fixture()
  const initial = structuredClone([personal, connectors])
  service.cloudSetup.suggest({ address: ip, user: secret })
  const report = await read()
  assert.deepEqual(report.cloud, { tool: true, configured: true, online: null, ownerControl: true, setup: 'awaiting_owner' })
  assert.deepEqual(report.memory, { automatic: false, read: true, summarize: true, recent: true, longTerm: 2 })
  assert.deepEqual(report.plans, { enabled: 1, drafts: 1, total: 2, tool: true })
  assert.deepEqual(report.connectors.github, { configured: true, tool: true, lastCheck: 'ok' })
  assert.deepEqual(report.connectors.email, { configured: true, tool: false, lastCheck: 'error' })
  assert.deepEqual(report.connectors.feishu, { configured: false, tool: true, lastCheck: null })
  assert.equal(report.connectors.wecom.lastCheck, null)
  assert.equal(report.visibility, 'session')
  assert.equal(report.work.createWorkspace, true)
  assert.equal(report.work.delegate, true)
  assert.equal(report.work.localDesktop, false)
  for (const name of ['readFiles', 'writeFiles', 'searchFiles', 'shell', 'webFetch', 'webSearch', 'subagents', 'jobs', 'todos', 'present']) {
    assert.equal(report.work[name], true, name)
  }
  const status = await service.cloudStep(agent, { type: 'status' })
  assert.equal(status.online, null)
  const guide = await definitions.get('personal_bot_connectors').execute({}, { agent })
  assertPrivate([report, guide, status, hint()])
  assert.deepEqual([personal, connectors], initial)
})

test('current model step limits MCP and ordinary tools, with only still visible DSH skill catalogs counted', async () => {
  const { read, agent, session } = fixture()
  const full = await read()
  assert.deepEqual(full.mcp, { tools: 1, loaders: 1, listResources: false, listTemplates: false, readResource: true })
  assert.deepEqual(full.skills, { tool: true, visible: 2, complete: false })
  const step = { agent, declarations: tools(['personal_bot_capabilities', 'list_mcp_resources', 'mcp__a__load_tools']) }
  const limited = await read(agent, step)
  assert.equal(limited.visibility, 'step')
  assert.equal(limited.mcp.listResources, true)
  assert.equal(limited.mcp.tools, 0)
  assert.equal(limited.mcp.loaders, 1)
  assert.equal(limited.skills.tool, false)
  assert.equal(limited.work.subagents, false)
  assert.equal(limited.connectors.github.tool, false)
  assert.equal((await read(agent, { ...step, agent: {} })).visibility, 'session')
  session.surface.nodes = [0]
  assert.deepEqual((await read()).skills, { tool: true, visible: 1, complete: true })
  session.surface.nodes = []
  assert.deepEqual((await read()).skills, { tool: true, visible: null, complete: null })
})

test('existing and new agent contexts refresh after pairing, control, memory, plan or tool changes', async () => {
  const { hint, read, names, personal, service, agent } = fixture()
  assert.match(hint(), /已配置，在线状态未验证/)
  assert.match(hint(), /用户已接管/)
  assert.match(hint(), /自动记忆暂停/)
  assert.match(hint(), /personal_bot_capabilities/)
  assert.match(hint(), /按需加载器 1/)
  personal.clear()
  names.splice(0, names.length, 'read', 'pwsh', 'personal_bot_capabilities')
  assert.match(hint(), /云电脑未配置/)
  assert.match(hint(), /自动记忆开启/)
  assert.match(hint(), /启用计划 0/)
  assert.match(hint(), /可见 MCP 工具 0/)
  assert.equal((await read()).work.shell, true)
  service.bots.set('default', { sessionId: 'new' })
  assert.equal(hint(), '')
  const replacement = { ...agent, id: 'new', session: { ...agent.session, id: 'new' } }
  const toolStep = { agent: replacement, declarations: tools(names) }
  assert.match(hint({ agent: replacement, scope: replacement, session: replacement.session, toolStep }), /自动记忆开启/)
})

test('unknown registries, scoped legacy lookup and unavailable state remain distinct from unavailable tools', async () => {
  const { read, agent, ctx, service, session } = fixture({ allowedWorkspaceIds: ['some-id'], allowedTargetSessionIds: [] })
  for (const registry of [{}, { getAll: () => { throw new Error(secret) } }]) {
    ctx.tools = registry
    const report = await read()
    assert.equal(report.work.shell, null)
    assert.equal(report.work.createWorkspace, false)
    assert.equal(report.work.delegate, false)
    assert.equal(report.skills.tool, null)
    assert.equal(report.mcp.tools, null)
    assert.equal(service.availableTools(), null)
  }
  ctx.tools.get = (name, scope) => {
    if (scope !== agent) throw new Error('unscoped')
    if (name === 'web_fetch') throw new Error(secret)
    return ['read', 'pwsh', 'skill', 'personal_bot_create_workspace', 'personal_bot_send', 'read_mcp_resource'].includes(name)
      ? { name } : undefined
  }
  service.agenda.table = null
  service.connectors = { get() { throw new Error(secret) } }
  session.eventAt = () => { throw new Error(secret) }
  const report = await read()
  assert.equal(report.visibility, 'lookup')
  assert.equal(report.work.readFiles, true)
  assert.equal(report.work.shell, true)
  assert.equal(report.work.webFetch, null)
  assert.equal(report.work.createWorkspace, false)
  assert.equal(report.work.delegate, false)
  assert.equal(report.mcp.tools, null)
  assert.equal(report.mcp.readResource, true)
  assert.equal(report.skills.tool, true)
  assert.equal(report.skills.visible, null)
  assert.equal(report.memory.automatic, null)
  assert.equal(report.plans.enabled, null)
  assert.equal(report.cloud.configured, null)
  assert.equal(report.connectors.github.configured, null)
  assertPrivate(report)
})

test('other sessions, children, missing identities and a switched preset do not receive owner facts', async () => {
  const { read, agent, hint, definitions } = fixture()
  for (const other of [
    null,
    { ...agent, id: 'unrelated' },
    { ...agent, session: { ...agent.session, header: { ...agent.session.header, origin: 'subagent' } } },
    { ...agent, session: { ...agent.session, header: { agentPreset: 'standard' } } },
  ]) {
    await assert.rejects(read(other))
    await assert.rejects(definitions.get('personal_bot_connectors').execute({}, { agent: other }))
    assert.equal(hint({ agent: other, scope: other }), '')
  }
  assert.equal(hint({ session: { id: 'foreign' } }), '')
  assert.equal(hint({ scope: {} }), '')
  assert.equal(hint({ toolStep: { agent, declarations: tools(['read']) } }), '')
  const preset = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(preset, /先调用 personal_bot_capabilities/)
  assert.match(preset, /已配置不代表在线/)
})

test('first call without a setup job or a recent summary survives DSH lossless output validation', async () => {
  const { service, agent, definitions, personal } = fixture()
  const call = (name, args) => definitions.get('personal_bot_' + name).execute(args, { agent })
  const assertLossless = value => assert.deepEqual(value, JSON.parse(JSON.stringify(value)))
  const status = await call('cloud', { type: 'status' })
  assertLossless(status)
  assert.equal(status.configured, true)
  assert.equal(status.takeover, true)
  assert.equal(status.ownerControl, true)
  assert.match(status.next, /Only status is allowed/)
  assert.equal(status.setup, 'idle')
  assert.equal(service.personalState().runtime.cloud, true)
  assertPrivate(status)
  personal.clear()
  assertLossless(await call('agenda', { operation: 'read' }))
  assertLossless(await call('capabilities', {}))
  assert.equal((await call('cloud', { type: 'status' })).configured, false)
  assert.equal(definitions.has('personal_bot_memory'), false)
})

test('reloading agent and model services cannot take down the owner panel or cloud discovery', async () => {
  const { service, ctx, read } = fixture()
  ctx.get = () => { throw new Error(secret) }
  const report = await read()
  assert.equal(report.cloud.configured, true)
  assert.equal(report.memory.summarize, false)
  ctx.agents.get = () => { throw new Error(secret) }
  const state = service.personalState()
  assert.equal(state.tools, null)
  assert.deepEqual(state.runtime, { capabilities: null, cloud: null, todos: null, present: null })
})

test('a missing frame id gives the model a recovery step and never sends input', async () => {
  const { service, agent, definitions, personal } = fixture()
  personal.get('owner').takeover = false
  await assert.rejects(definitions.get('personal_bot_cloud').execute({ type: 'type', text: 'abc' }, { agent }),
    /No input was sent.*frame_id.*Observe again/)
  assert.deepEqual(service.confirmations.list(), [])
})

test('nested optional fields are omitted without silently turning invalid numbers into null', async () => {
  const { toolOutput } = await import('../src/host/tool-output.js')
  assert.deepEqual(toolOutput({ rows: [{ optional: undefined, ok: true }], at: -0 }), { rows: [{ ok: true }], at: 0 })
  for (const result of [{ n: NaN }, { n: Infinity }, [undefined], { id: 1n }]) assert.throws(() => toolOutput(result))
})

test('progress tool rechecks owner identity after reading, and discloses no memories, plans or other activity', async () => {
  const { agent, session, definitions, hint } = fixture()
  const definition = definitions.get('personal_bot_agenda')
  const read = caller => definition.execute({ operation: 'progress' }, { agent: caller })
  assert.ok(definition.parameters.properties.operation.enum.includes('progress'))
  assert.match(hint(), /progress/)
  session.seq = 2
  session.readEvents = () => [
    { type: 'todo/write', data: { todos: [{ content: '核对产物', status: 'in_progress' }] } },
    { type: 'subagent/catalog', data: { childId: 'other', name: secret } },
  ]
  const response = await read(agent)
  assert.deepEqual(Object.keys(response), ['progress'])
  assert.equal(response.progress.items[0].text, '核对产物')
  assertPrivate(response)
  await assert.rejects(read({ ...agent, id: 'other' }))
  session.seq++
  const gate = Promise.withResolvers()
  session.readEvents = () => gate.promise
  const pending = read(agent)
  session.header.agentPreset = 'standard'
  gate.resolve([])
  await assert.rejects(pending)
})

test('a held desktop exposes status only, including when the model asks to change the connection', async () => {
  const { agent, definitions, service } = fixture()
  for (const type of ['setup', 'check', 'observe', 'right_click', 'run']) {
    await assert.rejects(definitions.get('personal_bot_cloud').execute({ type }, { agent }), /Owner has control/)
  }
  assert.deepEqual(service.cloudSetup.view(), { draft: null, job: null })
  assert.deepEqual(service.confirmations.list(), [])
})
