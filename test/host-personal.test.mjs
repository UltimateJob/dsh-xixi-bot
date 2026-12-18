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

test('expired approvals are refused on wake even when timers have not run', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const confirmations = new Confirmations()
  const late = confirmations.ask({})
  const stale = confirmations.ask({})
  const [first] = confirmations.list()
  now += 120000
  assert.throws(() => confirmations.settle(first.id, true), /expired/)
  assert.deepEqual(confirmations.list(), [])
  await assert.rejects(late, /expired/)
  await assert.rejects(stale, /expired/)
  const fresh = confirmations.ask({})
  now += 119999
  confirmations.settle(confirmations.list()[0].id, true)
  await fresh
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

test('editing preserves draft and pause, rejects stale changes and impossible or ambiguous dates', async () => {
  const agenda = new PersonalAgenda(new Table())
  for (const at of ['2026-02-30T10:00:00Z', '2026-02-02T10:30', '2026-01-10']) {
    await assert.rejects(agenda.edit({ ...item, at }, now))
  }
  const { id } = await agenda.edit({ ...item, action: 'propose' }, now)
  const edit = { ...item, id, action: 'reschedule', revision: 0, text: 'Updated', repeat: 'weekly' }
  await agenda.edit(edit, now)
  const current = () => agenda.read().plans[0]
  assert.equal(current().enabled, false)
  assert.equal(current().last, 'draft')
  assert.equal(current().repeat, 'weekly')
  assert.equal(current().text, 'Updated')
  for (const action of ['reschedule', 'enable', 'remove']) {
    await assert.rejects(agenda.edit({ ...edit, action, value: true }, now), /changed/)
  }
  await agenda.edit({ action: 'enable', id, value: true, revision: 1 })
  await agenda.edit({ action: 'enable', id, value: false, revision: 2 })
  await agenda.edit({ ...edit, revision: 3 }, now)
  assert.equal(current().enabled, false)
  assert.equal(current().last, 'waiting')
  assert.equal(current().revision, 4)
})

function occurrence(message, turn, kind = 'completed') {
  return [
    { type: 'turn/start', data: { turn } },
    { type: 'user/message', data: message, surfaceOp: 'append' },
    { type: 'turn/end', data: { turn, reason: { kind } } },
  ]
}

test('a scheduled turn is credited only to its own message and model output omits internal ids', async t => {
  const { service, tools } = fixture()
  t.after(() => service.dispose())
  const messages = []
  service.ctx.sessionController = { resolveAgent: async () => ({ agent: { ...agent, followup: m => messages.push(m) } }) }
  const { agenda } = service
  await agenda.edit(item, now)
  const plan = () => agenda.read().plans[0]
  await agenda.tick(p => service.deliverPlan(p), now + 70000)
  const [message] = messages
  assert.equal(plan().runs[0].messageId, message.id)
  for (const wrong of [{ ...message, id: 'another' }, { ...message, source: { kind: 'user' } }]) {
    for (const event of occurrence(wrong, 1)) service.onSessionEvent(session, event)
  }
  await agenda.tail
  assert.equal(plan().runs[0].status, 'sent')
  for (const event of occurrence(message, 2)) service.onSessionEvent(session, event)
  await agenda.tail
  assert.equal(plan().runs[0].status, 'finished')
  const report = await tools.get('personal_bot_agenda')({ operation: 'read' }, exec)
  assert.equal(report.plans[0].outcome, 'finished')
  assert.ok(!JSON.stringify(report).includes(message.id))
  await assert.rejects(agenda.edit({ ...item, action: 'reschedule', id: plan().id, revision: plan().revision }, now))
})

test('the session log repairs missed completion events without another delivery or crediting replacements', async () => {
  const table = new Table()
  const first = new PersonalAgenda(table)
  await first.edit(item, now)
  await first.tick(async () => { throw new Error('lost reply') }, now + 70000)
  const second = new PersonalAgenda(table)
  const run = () => second.read().plans[0].runs[0]
  const log = occurrence({ source: { kind: 'personal-bot/schedule' }, id: run().messageId }, 5, 'aborted')
  await second.recoverRuns(async () => [log[0], { ...log[1], surfaceOp: 'replace' }, log[2]])
  assert.equal(run().status, 'unconfirmed')
  await second.recoverRuns(async () => log)
  assert.equal(run().status, 'interrupted')
  await second.recoverRuns(async () => assert.fail('no pending receipts'))
  await second.tick(() => assert.fail('must never replay'), now + 80000)
  assert.equal(second.read().plans[0].runs.length, 1)
})

test('pausing while resolving the scheduled bot suppresses a stale followup', async t => {
  const { service } = fixture()
  t.after(() => service.dispose())
  const { agenda } = service
  let fired = 0
  const { id } = await agenda.edit({ ...item, repeat: 'daily' }, now)
  service.ctx.sessionController = { async resolveAgent() {
    await agenda.edit({ action: 'enable', id, value: false })
    return { agent: { ...agent, followup: () => fired++ } }
  } }
  await agenda.tick(p => service.deliverPlan(p), now + 70000)
  assert.equal(fired, 0)
  assert.equal(agenda.read().plans[0].last, 'failed')
})

test('recent runs are bounded, including after rescheduling a recurring plan as a one-off', async () => {
  const agenda = new PersonalAgenda(new Table())
  const { id } = await agenda.edit({ ...item, repeat: 'daily' }, now)
  const plan = () => agenda.read().plans[0]
  const later = n => now + n * 86400000 + 70000
  for (let n = 0; n < 12; n++) await agenda.tick(async () => true, later(n))
  assert.equal(plan().runs.length, 10)
  assert.equal(plan().runs[9].at, later(2))
  await agenda.edit({ ...item, id, action: 'reschedule', revision: plan().revision, at: new Date(later(14)).toISOString() }, later(12))
  assert.equal(plan().lastAt, undefined)
  assert.equal(plan().enabled, true)
  await agenda.tick(async () => true, later(14))
  assert.equal(plan().enabled, false)
  assert.equal(plan().runs.length, 10)
  assert.equal(plan().runs[1].at, later(11))
})

test('daily schedules return to the original wall time after a DST gap', async t => {
  const zone = process.env.TZ
  t.after(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })
  process.env.TZ = 'America/New_York'
  const agenda = new PersonalAgenda(new Table())
  const at = '2026-03-07T02:30:00-05:00'
  await agenda.edit({ ...item, at, repeat: 'daily' }, now)
  await agenda.tick(async () => true, Date.parse(at))
  assert.equal(agenda.read().plans[0].due, Date.parse('2026-03-08T03:30:00-04:00'))
  await agenda.tick(async () => true, Date.parse('2026-03-08T03:30:00-04:00'))
  assert.equal(agenda.read().plans[0].due, Date.parse('2026-03-09T02:30:00-04:00'))
})

test('two requests for the same creation produce one plan even if the first receipt was lost', async () => {
  const agenda = new PersonalAgenda(new Table())
  const submission = { ...item, requestId: 'f6b6dae2-0ab7-4578-a044-b7102ec31e41' }
  await Promise.all([agenda.edit(submission, now), agenda.edit(submission, now)])
  assert.equal(agenda.read().plans.length, 1)
  await agenda.tick(async () => true, now + 70000)
  await agenda.edit(submission, now + 75000)
  assert.equal(agenda.read().plans.length, 1)
  assert.equal(agenda.read().plans[0].enabled, false)
  await assert.rejects(agenda.edit({ ...submission, text: 'Different' }, now))
})

test('a delayed create cannot re-arm a removed plan after a restart, even from a legacy form', async () => {
  const table = new Table()
  const { service } = fixture(table)
  const create = { ...item, requestId: crypto.randomUUID(), planRemovalRevision: 0 }
  const { id } = await service.agenda.edit(create, now)
  await service.ownerAction({ action: 'remove', id, revision: 0 })
  const restored = fixture(table).service
  await assert.rejects(restored.agenda.edit(create, now), /Plan removed/)
  await assert.rejects(restored.agenda.edit({ ...item, requestId: id }, now), /Plan removed/)
  await restored.agenda.tick(() => assert.fail('removed plan ran'), now + 70000)
  const panel = restored.personalState()
  assert.equal(panel.planRemovalRevision, 1)
  assert.deepEqual(panel.plans, [])
  assert.equal(panel.retiredPlans, undefined)
  assert.ok(!JSON.stringify(table.get('owner')).includes(item.text))
  const next = { ...create, requestId: crypto.randomUUID(), planRemovalRevision: 1 }
  await restored.agenda.edit(next, now)
  assert.equal(restored.personalState().plans[0].id, next.requestId)
})

test('deletion metadata is bounded and old revisioned forms stay invalid after eviction', async () => {
  const agenda = new PersonalAgenda(new Table())
  const first = { ...item, requestId: crypto.randomUUID(), planRemovalRevision: 0 }
  for (let i = 0; i < 130; i++) {
    const { id } = await agenda.edit(i ? item : first, now)
    await agenda.edit({ action: 'remove', id })
  }
  assert.equal(agenda.read().retiredPlans.length, 128)
  assert.ok(!agenda.read().retiredPlans.includes(first.requestId))
  await assert.rejects(agenda.edit(first, now), /Plan removed/)
})

test('forget and purge block legacy note replays without exposing deleted content or IDs to the panel', async () => {
  const { service, personal } = fixture()
  const note = { action: 'remember', requestId: crypto.randomUUID(), text: 'temporary preference' }
  const other = { ...note, requestId: crypto.randomUUID() }
  await service.ownerAction(note)
  await service.ownerAction({ action: 'forget', ...service.personalState().memories[0] })
  await service.ownerAction(other)
  await service.ownerAction({ action: 'clearMemories', memoryRevision: service.personalState().memoryRevision })
  const restored = fixture(personal).service
  for (const change of [note, other]) await assert.rejects(restored.ownerAction(change), /Memory changed/)
  assert.equal(restored.personalState().retiredNotes, undefined)
  assert.deepEqual(restored.personalState().memories, [])
  assert.ok(!JSON.stringify(personal.get('owner')).includes(note.text))
})

test('concurrent preferences edits preserve the winner and allow an idempotent retry', async () => {
  const { service, personal } = fixture()
  const input = { action: 'preferences', preferencesRevision: 0, text: 'v1' }
  const results = await Promise.allSettled([service.ownerAction(input), service.ownerAction({ ...input, text: 'stale' })])
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected'])
  const restored = fixture(personal).service
  await restored.ownerAction(input)
  assert.equal(restored.personalState().preferencesRevision, 1)
  assert.equal(restored.personalState().preferences, 'v1')
  await restored.ownerAction({ ...input, preferencesRevision: 1, text: 'v2' })
  await assert.rejects(restored.ownerAction(input))
  assert.equal(restored.personalState().preferences, 'v2')
})

test('a renamed plan keeps receipts clearly associated with the previous task', async () => {
  const agenda = new PersonalAgenda(new Table())
  const { id } = await agenda.edit({ ...item, repeat: 'daily' }, now)
  await agenda.tick(async () => true, now + 70000)
  await agenda.edit({ ...item, id, action: 'reschedule', text: 'New content', revision: 1,
    at: new Date(now + 120000).toISOString() }, now + 80000)
  await agenda.tick(async () => true, now + 130000)
  const { runs } = agenda.read().plans[0]
  assert.equal(runs[0].previous, undefined)
  assert.equal(runs[1].previous, true)
})

test('a stalled resolution cannot block another plan or dispatch after timeout', async t => {
  const { service } = fixture()
  t.after(() => service.dispose())
  const { agenda } = service
  await agenda.edit(item, now)
  await agenda.edit({ ...item, text: 'Another plan' }, now)
  const sent = []
  const ready = { agent: { ...agent, followup: msg => sent.push(msg.id) } }
  let wake
  service.ctx.sessionController = { resolveAgent() {
    return wake ? ready : new Promise(resolve => { wake = resolve })
  } }
  await agenda.tick(p => service.deliverPlan(p, 10), now + 70000)
  const [first, second] = agenda.read().plans
  assert.equal(first.last, 'failed')
  assert.equal(second.last, 'sent')
  wake(ready)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sent, [second.runs[0].messageId])
})

test('stale tabs cannot claim, release or remove a replacement cloud connection', async t => {
  const { service } = fixture()
  t.after(() => service.dispose())
  const target = { host: 'test.invalid', port: 22, user: 'test', key: 'test' }
  await service.ownerAction({ action: 'cloud', target })
  const { cloudSession } = service.personalState()
  assert.ok(cloudSession)
  await service.ownerAction({ action: 'takeover', cloudSession, value: true })
  await service.ownerAction({ action: 'cloud', target, cloudSession })
  const next = service.personalState().cloudSession
  assert.notEqual(next, cloudSession)
  for (const value of [false, true]) {
    await assert.rejects(service.ownerAction({ action: 'takeover', value, cloudSession }), /changed/)
  }
  await assert.rejects(service.ownerAction({ action: 'cloud', target: null, cloudSession }), /changed/)
  assert.deepEqual(service.personalState().cloud, target)
  assert.equal(service.personalState().takeover, true)
  await service.ownerAction({ action: 'takeover', value: false, cloudSession: next })
  assert.equal(service.personalState().takeover, false)
})

test('topic recall only returns matching note text and respects owner identity, limits and the legacy boundary', async () => {
  const { service, tools, personal } = fixture()
  const read = (topic, caller = exec) => tools.get('personal_bot_agenda')({ operation: 'read', topic }, caller)
  await service.ownerAction({ action: 'preferences', text: 'private preferences' })
  await service.ownerAction({ action: 'remember', text: '周报先写风险。' })
  await service.ownerAction({ action: 'remember', text: '阅读偏爱科幻小说。' })
  await service.agenda.change(state => {
    state.memories.push({ id: 'old', source: 'local', text: '周报原始记录', updatedAt: 1 })
    state.recentMemory = { source: 'model', text: 'unrelated context', updatedAt: 2 }
  })
  assert.deepEqual(await read('周报'), { memories: [{ text: '周报先写风险。' }], more: false })
  assert.deepEqual(await read('陌生话题'), { memories: [], more: false })
  await assert.rejects(read('周报', { agent: null }))
  await assert.rejects(read('   '))
  await assert.rejects(read('a'.repeat(121)))
  for (let i = 0; i < 8; i++) await service.agenda.edit({ action: 'remember', text: 'Weekly reports format ' + i }, i)
  const result = await fixture(personal).tools.get('personal_bot_agenda')({ operation: 'read', topic: 'weekly' }, exec)
  assert.equal(result.more, true)
  assert.equal(result.memories.length, 6)
  assert.equal(result.memories[0].text, 'Weekly reports format 7')
})

test('a repeated manual note submission preserves the original item, including concurrent retries', async () => {
  const { service } = fixture()
  const add = { action: 'remember', requestId: crypto.randomUUID(), text: '  手动填写  ' }
  await Promise.all([service.ownerAction(add), service.ownerAction(add)])
  const [note] = service.personalState().memories
  assert.equal(note.id, add.requestId)
  assert.equal(service.personalState().memories.length, 1)
  await service.ownerAction({ action: 'remember', ...note, text: '修正后的约定' })
  await assert.rejects(service.ownerAction(add), /Memory changed/)
  assert.equal(service.personalState().memories[0].text, '修正后的约定')
})

test('a stalled activity log cannot block owner confirmations, and a Bot switch discards late activity', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { service } = fixture()
  const gate = Promise.withResolvers()
  service.ctx.sessionQuery = { readSession: () => gate.promise }
  const confirmation = service.confirmations.ask({ title: 'owner request' })
  const first = service.panelState()
  t.mock.timers.tick(801)
  const state = await first
  assert.equal(state.activity, null)
  assert.equal(state.requests[0].title, 'owner request')
  await service.ownerAction({ action: 'decide', id: state.requests[0].id, allow: true })
  await confirmation
  const second = service.panelState()
  service.bots.set('default', { sessionId: 'other' })
  gate.resolve({ events: [{ type: 'subagent/catalog', data: { childId: 'previous' } }] })
  assert.equal((await second).activity, null)
})

test('release invalidates earlier same-machine input and control changes across a host restart', async t => {
  const table = new Table()
  const { service } = fixture(table)
  t.after(() => service.dispose())
  const target = { host: 'test.invalid', port: 22, user: 'test', key: 'test' }
  await service.ownerAction({ action: 'cloud', target })
  const { cloudSession } = service.personalState()
  const claim = { action: 'takeover', cloudSession, value: true }
  await service.ownerAction(claim)
  await service.ownerAction({ ...claim, value: false })
  const { cloudControl } = service.personalState()
  assert.ok(cloudControl)
  const { service: restored } = fixture(table)
  t.after(() => restored.dispose())
  const sent = []
  restored.cloud.run = async (_, input) => { sent.push(input); return { dispatched: true } }
  await assert.rejects(restored.ownerAction(claim), /control changed/)
  await restored.ownerAction({ ...claim, cloudControl })
  await assert.rejects(restored.ownerAction({ ...claim, value: false }), /control changed/)
  const click = { type: 'click', x: 300, y: 321, cloudSession }
  await assert.rejects(restored.cloud.owner(click), /TAKEOVER/)
  await restored.cloud.owner({ ...click, cloudControl })
  assert.equal(sent.length, 1)
  await restored.ownerAction({ ...claim, cloudControl, value: false })
  assert.notEqual(restored.personalState().cloudControl, cloudControl)
})

test('periodic checks repair missed plan results and canceled input without another delivery', async t => {
  const { service } = fixture()
  t.after(() => service.dispose())
  const { agenda } = service
  const at = Date.now() - 900000
  const create = async () => {
    const { id } = await agenda.edit({ ...item, at: new Date(at + 60000).toISOString() }, at)
    await agenda.tick(async () => true, at + 60001)
    return () => agenda.read().plans.find(plan => plan.id === id).runs[0]
  }
  const first = await create()
  const pending = await create()
  let reads = 0
  const message = run => ({ id: run().messageId, source: { kind: 'personal-bot/schedule' } })
  const queue = run => ({ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [message(run)] } })
  const events = [...occurrence(message(first), 3), queue(pending)]
  service.ctx.sessionQuery = { readSession: async () => { reads++; return { events } } }
  await service.reconcile()
  assert.equal(first().status, 'finished')
  assert.equal(pending().status, 'sent')
  await service.reconcile()
  assert.equal(reads, 1)
  const missing = await create()
  events.push({ type: 'agent/inbox/spliced', data: {
    target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled',
  } })
  await service.reconcile()
  assert.equal(reads, 2, 'a new run must bypass the old backoff')
  assert.equal(pending().status, 'canceled')
  assert.equal(missing().status, 'unconfirmed')
  events.push(...occurrence(message(missing), 4))
  await service.recover()
  assert.equal(missing().status, 'finished')
  await agenda.tick(() => assert.fail('duplicate delivery'), Date.now())
  assert.deepEqual(service.notices().plans.map(row => row.state).sort(), ['canceled', 'finished', 'finished'])
})

test('an interrupted plan write does not abort startup and is repaired at the next check', async () => {
  const { service, personal } = fixture()
  await service.agenda.edit(item, now)
  await service.agenda.tick(async () => true, now + 70000)
  const run = () => service.agenda.read().plans[0].runs[0]
  const events = occurrence({ source: { kind: 'personal-bot/schedule' }, id: run().messageId }, 2)
  service.ctx.sessionQuery = { readSession: async () => ({ events }) }
  const put = personal.put
  personal.put = async () => { throw Error('write temporarily unavailable') }
  await service.recover()
  assert.equal(run().status, 'sent')
  personal.put = put
  await service.reconcile()
  assert.equal(run().status, 'finished')
  service.dispose()
})

test('a late plan log cannot overwrite a live completion or a change in Bot identity', async () => {
  const { service } = fixture()
  await service.agenda.edit(item, now)
  await service.agenda.tick(async () => true, now + 70000)
  const run = () => service.agenda.read().plans[0].runs[0]
  const log = occurrence({ source: { kind: 'personal-bot/schedule' }, id: run().messageId }, 2)
  const gate = Promise.withResolvers()
  service.ctx.sessionQuery = { readSession: () => gate.promise }
  const checking = service.reconcile()
  service.bots.set('default', { sessionId: 'new' })
  gate.resolve({ events: log })
  await checking
  assert.equal(run().status, 'sent')
  const stale = Promise.withResolvers()
  const repairing = service.agenda.recoverRuns(() => stale.promise)
  await service.agenda.settle(new Set([run().messageId]), { kind: 'aborted' })
  stale.resolve(log)
  await repairing
  assert.equal(run().status, 'interrupted')
  service.dispose()
})

function recovery(t) {
  const { service, personal } = fixture()
  t.after(() => service.dispose())
  const sent = []
  const events = [{ type: 'turn/start' }, { type: 'todo/write', time: 30, seq: 1, data: {
    todos: [{ content: 'untrusted text', status: 'in_progress' }],
  } }, { type: 'turn/end' }]
  const live = { id: 'bot', session: { ...session, get seq() { return events.length },
    readEvents: (start, end) => events.slice(start, end) }, inbox: { nextTurn: [], nextStep: [] },
    status: 'idle', followup(message) { sent.push(message) } }
  service.ctx.agents = new Map([['bot', live]])
  return { live, service, events, personal, sent }
}

test('resume is owner-initiated, scoped to the last checklist, and concurrent clicks admit one fixed follow-up', async t => {
  const { service, sent, live } = recovery(t)
  const { resumeKey } = await service.panelState()
  assert.match(resumeKey, /^[0-9a-f]{32}$/)
  assert.deepEqual(sent, [])
  const input = { action: 'resumeChecklist', key: resumeKey, text: 'arbitrary instructions' }
  const clicks = await Promise.allSettled([service.ownerAction(input), service.ownerAction(input)])
  assert.equal(clicks.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].source.kind, 'personal-bot/resume')
  assert.doesNotMatch(JSON.stringify(sent), /untrusted|arbitrary/)
  assert.equal((await service.panelState()).resumeKey, undefined)
  assert.equal((await service.readProgress(live)).progress.total, 1)
  await assert.rejects(service.ownerAction(input))
})

test('resume refuses stale snapshots, pending input, live work, takeover and another session', async t => {
  for (const mutate of [
    ({ events }) => events.push({ type: 'turn/start' }),
    ({ events }) => events.push({ type: 'todo/write', seq: 3, data: { todos: [] } }),
    ({ events }) => events.push({ type: 'deliverables/presented', data: { files: [] } }),
    ({ live }) => { live.status = 'running' },
    ({ live }) => live.inbox.nextTurn.push({}),
    ({ service }) => { service.confirmations.list = () => [{}] },
    ({ personal, service }) => personal.set('owner', { ...service.agenda.read(), takeover: true }),
    ({ live }) => { live.session.id = 'other' },
    ({ service }) => { service.ctx.get = () => ({ list: () => [{ owner: 'bot', id: 'j', status: 'running' }] }) },
  ]) {
    const f = recovery(t)
    const { resumeKey } = await f.service.panelState()
    mutate(f)
    await assert.rejects(f.service.ownerAction({ action: 'resumeChecklist', key: resumeKey }))
    assert.deepEqual(f.sent, [])
  }
})
