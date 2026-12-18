import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { PersonalBotService } from '../src/host/service.js'
import { apply } from '../tools.js'

class Table extends Map {
  async put(key, value) { this.set(key, structuredClone(value)) }
}

function fixture(table = new Table()) {
  const bot = { id: 'bot', session: { id: 'bot', header: { agentPreset: 'personal-bot' } } }
  const service = new PersonalBotService({
    ctx: {}, bots: new Table([['default', { sessionId: 'bot' }]]),
    tasks: new Table(), personal: table,
  })
  const tools = new Map()
  apply({ personalBot: service, tools: { register: tool => tools.set(tool.name, tool) }, effect: fn => fn() })
  const query = (operation, project, agent = bot) =>
    tools.get('personal_bot_agenda').execute({ operation, project }, { agent })
  const emit = (type, data, id = 'bot') => service.onSessionEvent({ id }, { type, data })
  const start = turn => emit('turn/start', { turn })
  const finish = async (turn, kind = 'completed') => {
    emit('turn/end', { turn, reason: { kind } })
    await service.agenda.tail
  }
  const bind = (id, turn = service.projects.turn) =>
    service.projects.bind(turn, { id, path: join('/workspace', id) })
  const list = () => service.personalState().projects
  const todo = status => emit('todo/write', { todos: [{ status, content: 'SECRET' }] })
  return { service, table, bot, emit, start, finish, bind, todo, list, query }
}

test('workspace history survives restart without retaining a transcript or crossing project boundaries', async () => {
  const f = fixture()
  f.start(1)
  f.todo('in_progress')
  await f.bind('Tide')
  assert.equal(f.list()[0].active, true)
  f.emit('deliverables/presented', { files: [
    { path: '/workspace/Tide/file.csv' }, { path: '/workspace/Tide/nested/file.csv' },
    { path: '/workspace/Tide2/foreign.csv' }, { path: '/workspace/Tide/../foreign.csv' },
    { path: '/workspace/Tide/password.txt' }, { path: 'relative.csv' },
  ] })
  f.todo('completed')
  await f.finish(1)
  f.start(2)
  await f.bind('Cedar')
  f.todo('pending')
  f.emit('todo/write', { todos: [] }, 'other')
  f.emit('deliverables/presented', { files: [{ path: '/workspace/Cedar/foreign.csv' }] }, 'other')
  await f.finish(2, 'interrupted')
  const r = fixture(f.table)
  const [cedar, tide] = r.list()
  assert.equal(cedar.history[0].state, 'interrupted')
  assert.equal(tide.history[0].state, 'delivered')
  assert.deepEqual(tide.history[0].files, ['file.csv'])
  assert.doesNotMatch(JSON.stringify(f.table.get('owner')), /SECRET|foreign|password|workspace\/|relative.csv/)
  assert.equal((await r.query('progress', 'Tide')).progress.completed, 1)
  assert.equal((await r.query('progress', 'id:' + cedar.ref)).progress.completed, 0)
  assert.equal((await r.query('progress', 'id:' + cedar.ref.slice(0, 8))).project.title, 'Cedar')
  assert.equal((await r.query('progress', 'id:' + cedar.ref.slice(0, 7))).project, null)
  assert.deepEqual(await r.query('progress', 'missing'), { project: null, progress: null })
  assert.deepEqual((await r.query('projects')).projects.map(item => item.title), ['Cedar', 'Tide'])
  await assert.rejects(r.query('projects', undefined, null))
  r.service.config.allowedWorkspaceIds = ['Tide']
  assert.deepEqual(r.list().map(item => item.title), ['Tide'])
  assert.equal((await r.query('progress', 'Cedar')).project, null)
  r.service.bots.set('default', { sessionId: 'other' })
  assert.deepEqual(r.list(), [])
})

test('ambiguous short IDs and duplicate names never select a project by recency', async () => {
  const f = fixture()
  for (const [turn, id] of [[1, 'A'], [2, 'B']]) {
    f.start(turn)
    await f.bind(id)
    await f.finish(turn)
  }
  await f.service.agenda.change(draft => {
    const [one, two] = draft.projects
    two.ref = one.ref.slice(0, 8) + two.ref.slice(8)
    two.title = one.title
  })
  const [one] = f.list()
  for (const key of [one.title, 'id:' + one.ref.slice(0, 8)]) {
    assert.deepEqual(await f.query('progress', key), { project: null, progress: null })
  }
  assert.equal((await f.query('progress', 'id:' + one.ref)).project.ref, one.ref)
})

test('cold partial work is unconfirmed and only the latest owner revision may remove it', async () => {
  const f = fixture()
  f.start(1)
  await f.bind('A')
  f.todo('pending')
  await f.service.agenda.tail
  const remove = entry => ({ action: 'forgetProject', ref: entry.ref, revision: entry.revision })
  const initial = remove(f.list()[0])
  await assert.rejects(f.service.ownerAction(initial))
  const r = fixture(f.table)
  assert.equal(r.list()[0].active, false)
  assert.equal(r.list()[0].history[0].state, 'unconfirmed')
  await r.service.ownerAction({ action: 'preferences', text: 'keep' })
  r.start(2)
  await r.bind('A')
  r.todo('completed')
  await r.finish(2)
  await assert.rejects(r.service.ownerAction(initial))
  const latest = remove(r.list()[0])
  await r.service.ownerAction(latest)
  assert.deepEqual(r.list(), [])
  assert.equal(r.service.personalState().preferences, 'keep')
  await assert.rejects(r.service.ownerAction(latest))
})

test('unrelated followups and late or ambiguous workspace results cannot claim a checklist', async () => {
  const f = fixture()
  f.start(1)
  const old = f.service.projects.turn
  await f.finish(1)
  f.start(2)
  await f.bind('Late', old)
  f.todo('pending')
  await f.finish(2)
  assert.deepEqual(f.list(), [])
  f.start(3)
  await f.bind('Alpha')
  f.todo('completed')
  await f.bind('Beta')
  f.todo('pending')
  await f.finish(3)
  assert.equal(f.list()[0].history[0].progress, undefined)
  assert.equal(f.list()[0].history[0].state, 'unconfirmed')
  assert.equal(f.list().length, 1)
})

test('project history is capped at three turns and twenty workspaces', async () => {
  const f = fixture()
  for (let i = 1; i <= 25; i++) {
    f.start(i)
    await f.bind('Project' + Math.min(21, i))
    f.todo('completed')
    await f.finish(i)
  }
  assert.equal(f.list().length, 20)
  assert.deepEqual(f.list()[0].history.map(item => item.turn), [25, 24, 23])
  assert.equal(f.list().at(-1).title, 'Project2')
})
