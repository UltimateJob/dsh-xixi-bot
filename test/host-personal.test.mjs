import test from 'node:test'
import assert from 'node:assert/strict'
import { PersonalAgenda, Confirmations } from '../src/host/personal.js'
import { PersonalBotService } from '../src/host/service.js'
import { apply } from '../tools.js'
import { apply as applyConnectors } from '../connector-tools.js'

class Table extends Map {
  async put(id, value) { this.set(id, structuredClone(value)) }
}
const now = Date.parse('2026-01-10T08:00:00+08:00')
const item = { action: 'create', text: 'Review work', at: new Date(now + 60000).toISOString(), repeat: 'once' }
const session = { id: 'bot', header: { agentPreset: 'personal-bot' } }
const agent = { id: 'bot', session }
const exec = { agent, signal: new AbortController().signal }
function fixture(personal = new Table()) {
  const service = new PersonalBotService({
    ctx: {}, bots: new Table([['default', { sessionId: 'bot' }]]),
    tasks: new Table(), connectors: new Table(), personal,
  })
  const tools = new Map()
  const ctx = { personalBot: service, tools: { register: t => tools.set(t.name, t.execute) }, effect: fn => fn() }
  apply(ctx)
  applyConnectors(ctx)
  return { service, tools, personal }
}

test('plans and preferences survive concurrent edits and restart, overdue work fires only once', async () => {
  const table = new Table()
  const agenda = new PersonalAgenda(table)
  await Promise.all([agenda.edit(item, now), agenda.edit({ action: 'preferences', text: '中文' })])
  assert.equal(agenda.read().preferences, '中文')
  let sent = 0
  const deliver = async () => {
    assert.equal(table.get('owner').plans[0].last, 'unconfirmed')
    sent++
    return true
  }
  const later = now + 70000
  await Promise.all([agenda.tick(deliver, later), agenda.tick(deliver, later)])
  await new PersonalAgenda(table).tick(deliver, later)
  assert.equal(sent, 1)
  assert.equal(agenda.read().plans[0].last, 'sent')
  await assert.rejects(agenda.edit({ action: 'enable', id: agenda.read().plans[0].id, value: true }))
})

test('draft, activation, coalescing, ambiguous delivery, pause, removal and invalid time', async () => {
  const agenda = new PersonalAgenda(new Table())
  await assert.rejects(agenda.edit({ ...item, at: 'invalid' }, now))
  const { id } = await agenda.edit({ ...item, repeat: 'weekly', action: 'propose' }, now)
  let sent = 0
  const deliver = async () => { sent++; throw Error('lost receipt') }
  const later = now + 28 * 86400000 + 70000
  await agenda.tick(deliver, later)
  assert.equal(sent, 0)
  await agenda.edit({ action: 'enable', id, value: true })
  await agenda.tick(deliver, later)
  assert.equal(agenda.read().plans[0].last, 'unconfirmed')
  assert.ok(agenda.read().plans[0].due > later)
  await agenda.edit({ action: 'enable', id, value: false })
  await agenda.tick(deliver, later + 8 * 86400000)
  assert.equal(sent, 1)
  await agenda.edit({ action: 'remove', id })
  assert.deepEqual(agenda.read().plans, [])
})

test('agenda tools honor Bot identity and cannot activate a draft', async () => {
  const { tools, service } = fixture()
  const agenda = tools.get('personal_bot_agenda')
  await assert.rejects(agenda({ operation: 'read' }, { agent: null }))
  const draft = await agenda({ ...item, operation: 'propose', at: new Date(Date.now() + 100000).toISOString() }, exec)
  assert.equal(draft.enabled, false)
  await service.ownerAction({ action: 'preferences', text: 'Concise' })
  assert.equal((await agenda({ operation: 'read' }, exec)).preferences, 'Concise')
})

test('desktop tool forwards snake case fields, waits for the owner and respects persistent takeover', async () => {
  const { service, tools, personal } = fixture()
  const run = args => tools.get('personal_bot_desktop')(args, exec)
  const { frame } = await run({ operation: 'observe', app: 'Mail' })
  const commit = run({ operation: 'commit', call_id: 'c1', frame_id: frame.id, actions: [{ id: 'a', type: 'key', key: 'Enter' }] })
  const [pending] = service.personalState().requests
  assert.ok(pending)
  await assert.rejects(run({ operation: 'approve', action_id: 'a' }))
  await service.ownerAction({ action: 'decide', id: pending.id, allow: true })
  const result = await commit
  assert.equal(result.decisions[0].decision, 'EXECUTE')
  assert.equal(result.callId, 'c1')
  assert.equal((await run({ operation: 'result', call_id: 'c1', ok: true })).status, 'verified')
  await service.ownerAction({ action: 'takeover', value: true })
  assert.ok(fixture(personal).service.guard({ name: 'cua_run_code', agent }))
  await assert.rejects(run({ operation: 'resume' }))
  await service.ownerAction({ action: 'takeover', value: false })
  assert.equal(service.guard({ name: 'cua_run_code', agent }), undefined)
})

test('connector tools send the right arguments, redact secrets and enforce one-time approval', async () => {
  const { service, tools } = fixture()
  service.connectorSave = (id, config) => ({
    id, configured: config.token === 'private-test', status: 'ok',
    message: 'Private provider message', values: { apiBase: 'private host' },
  })
  const save = tools.get('personal_bot_connector_save')({ connector_id: 'github', config: { token: 'private-test' } }, exec)
  const [request] = service.personalState().requests
  assert.ok(!JSON.stringify(request).includes('private-test'))
  await service.ownerAction({ action: 'decide', id: request.id, allow: true })
  assert.deepEqual(await save, { id: 'github', configured: true, status: 'ok' })
  await assert.rejects(service.ownerAction({ action: 'decide', id: request.id, allow: true }))
  const remove = tools.get('personal_bot_connector_remove')({ connector_id: 'github' }, exec)
  await service.ownerAction({ action: 'decide', id: service.personalState().requests[0].id, allow: false })
  await assert.rejects(remove, /declined/)
  service.connectors.set('github', { updatedAt: 1, config: {}, status: 'ok' })
  let calls = 0
  service.connectorCall = async () => { calls++; return [] }
  const other = { agent: { id: 'other' } }
  const list = tools.get('pb_github_list_repositories')
  await assert.rejects(list({}, other), /sharing/)
  await service.ownerAction({ action: 'shared', value: true })
  assert.deepEqual(await list({}, other), { items: [] })
  const write = tools.get('pb_github_create_issue')({ owner: 'x', repo: 'y', title: 'z' }, exec)
  const [approval] = service.personalState().requests
  assert.equal(calls, 1)
  await service.ownerAction({ action: 'decide', id: approval.id, allow: true })
  await write
  assert.equal(calls, 2)
  assert.equal((await tools.get('personal_bot_connectors')({}, exec)).connectors.length, 5)
})

test('write confirmations are bound to the exact payload, connection and sharing setting', async () => {
  const { service, tools } = fixture()
  const account = { updatedAt: 5, config: { token: 'original' }, status: 'ok' }
  service.connectors.set('github', account)
  const calls = []
  service.connectorCall = async (_id, _operation, args) => { calls.push(args); return { number: 7 } }
  const write = tools.get('pb_github_create_issue')
  const approve = () => service.ownerAction({ action: 'decide', id: service.personalState().requests[0].id, allow: true })
  const args = { owner: 'x', repo: 'y', title: 'Reviewed' }
  const pending = write(args, exec)
  args.title = 'Changed'
  await approve()
  await pending
  assert.equal(calls[0].title, 'Reviewed')
  const switched = write(args, exec)
  account.config.token = 'replaced'
  await approve()
  await assert.rejects(switched, /Connection changed/)
  await service.ownerAction({ action: 'shared', value: true })
  const revoked = write(args, { agent: { id: 'other' } })
  await service.ownerAction({ action: 'shared', value: false })
  await approve()
  await assert.rejects(revoked, /Connection changed/)
  assert.equal(calls.length, 1)
})

test('timeout and cancellation remove pending confirmations', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const confirmations = new Confirmations()
  const request = confirmations.ask({ title: 'test' })
  t.mock.timers.tick(120001)
  await assert.rejects(request)
  const cancel = new AbortController()
  const request2 = confirmations.ask({}, cancel.signal)
  cancel.abort()
  await assert.rejects(request2)
  assert.deepEqual(confirmations.list(), [])
})

test('an approval invalidated by a new screen is never released', async () => {
  const { service, tools } = fixture()
  const run = args => tools.get('personal_bot_desktop')(args, exec)
  const { frame } = await run({ operation: 'observe', app: 'Mail' })
  const commit = run({ operation: 'commit', frame_id: frame.id, actions: [{ type: 'key', key: 'Enter' }] })
  const [request] = service.personalState().requests
  await run({ operation: 'observe', app: 'Calendar' })
  await service.ownerAction({ action: 'decide', id: request.id, allow: true })
  await assert.rejects(commit, /Observe/)
  assert.equal(service.desktop.report().counts.executed, 0)
})

test('tool status reflects the actual registered Agent, not a preset assumption', () => {
  const { service } = fixture()
  assert.equal(service.availableTools(), null)
  service.ctx.agents = new Map([[agent.id, agent]])
  service.ctx.tools = { getAll(scope) {
    assert.equal(scope, agent)
    return [{ name: 'web_fetch' }, { name: 'cua_run_code' }]
  } }
  assert.deepEqual(service.availableTools(), { web: true, files: false, shell: false, desktop: true })
})

test('owner memories survive reload, reject stale edits and are read-only to the registered agent', async () => {
  const { service, personal } = fixture()
  await service.ownerAction({ action: 'preferences', text: '中文' })
  await service.ownerAction({ action: 'remember', text: '  发布前运行测试  ' })
  const restored = fixture(personal).service
  const [note] = restored.assistantPlan(agent, { operation: 'read' }).memories
  assert.equal(note.text, '发布前运行测试')
  assert.throws(() => restored.assistantPlan({ ...agent, id: 'stranger', session: { ...session, id: 'stranger' } }, { operation: 'read' }))
  await restored.ownerAction({ action: 'remember', ...note, text: '更新' })
  await assert.rejects(restored.ownerAction({ action: 'forget', ...note }))
  await assert.rejects(restored.ownerAction({ action: 'remember', text: '  ' }))
  await assert.rejects(restored.ownerAction({ action: 'remember', text: 'a'.repeat(601) }))
  const state = await restored.panelState()
  assert.equal(state.activity, null)
  assert.equal(state.preferences, '中文')
  assert.equal(state.memories[0].text, '更新')
  await restored.ownerAction({ action: 'forget', ...state.memories[0] })
  assert.deepEqual(restored.personalState().memories, [])
})
