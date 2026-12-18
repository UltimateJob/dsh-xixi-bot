import test from 'node:test'
import assert from 'node:assert/strict'
import { ActivityFeed, projectEvents } from '../src/host/activity.js'

test('activity contains only allowlisted metadata for successful, matched tool calls', () => {
  const events = []
  function tool(name, args, isError = false) {
    const callId = 'id' + events.length
    events.push({ type: 'tool/call', data: { name, callId, arguments: JSON.stringify(args) } })
    events.push({ type: 'tool/result', time: events.length, data: { message: { toolCallId: callId, isError, content: 'SECRET' } } })
  }
  tool('write', { file_path: 'out.txt', content: 'SECRET' })
  tool('edit', { file_path: 'out.txt', new_string: 'SECRET' })
  tool('write', { file_path: 'SECRET' }, true)
  tool('read', { file_path: 'in.txt' })
  tool('apply_patch', { input: '*** Add File: a.js\n+SECRET\n*** Update File: old\n*** Move to: new\n*** Delete File: SECRET' })
  tool('web_fetch', { url: 'https://user:SECRET@example.org/SECRET?q=SECRET#SECRET' })
  tool('web_fetch', { url: 'file:///SECRET' })
  tool('skill', { name: 'review' })
  tool('mcp__example__demo', { token: 'SECRET' })
  tool('personal_bot_connector_save', { token: 'SECRET' })
  const data = projectEvents(events, 'bot')
  assert.deepEqual(data.outputs.map(row => row.label), ['a.js', 'new', 'out.txt'])
  assert.deepEqual(data.sources.map(row => row.label), ['in.txt'])
  assert.deepEqual(data.skills.map(row => row.label), ['mcp__example__demo', 'review'])
  assert.equal(data.web[0].label, 'https://example.org')
  assert.doesNotMatch(JSON.stringify(data), /SECRET/)
})

test('activity bounds log reads, ignores foreign jobs and refreshes live status between events', async () => {
  let reads = 0
  const job = { owner: 'bot', kind: 'bash', id: 'j', status: 'running', label: 'pnpm test --key SECRET' }
  const child = { status: 'running' }
  const session = { seq: 1700, async readEvents(from, to) {
    reads++
    assert.deepEqual([from, to], [200, 1700])
    return [
      { type: 'job/settled', data: { owner: 'other', jobId: 'SECRET', kind: 'bash' } },
      { type: 'job/registered', data: { owner: 'bot', jobId: 'j', kind: 'bash' } },
      { type: 'subagent/catalog', data: { childId: 'child', name: 'Scout' } },
    ]
  } }
  const ctx = { agents: new Map([['bot', { session }], ['child', child]]),
    get: () => ({ list: () => [job, { id: 'SECRET' }, { id: 'SECRET', owner: 'other' }] }) }
  const feed = new ActivityFeed()
  const data = await feed.read(ctx, 'bot')
  assert.equal(data.agents[0].status, 'running')
  assert.equal(data.jobs[0].label, 'pnpm test')
  assert.doesNotMatch(JSON.stringify(data), /SECRET/)
  job.status = 'completed'
  child.status = 'idle'
  const next = await feed.read(ctx, 'bot')
  assert.equal(next.agents[0].status, 'idle')
  assert.equal(next.jobs[0].status, 'completed')
  assert.equal(reads, 1)
})

test('a slow history read is shared, expires and cannot replace a newer cached answer', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const stale = Promise.withResolvers()
  const events = label => [{ type: 'subagent/catalog', data: { childId: 'child', label } }]
  let calls = 0
  const session = { seq: 1, readEvents: () => ++calls === 1 ? stale.promise : events('new') }
  const ctx = { agents: new Map([['bot', { session }]]) }
  const feed = new ActivityFeed()
  const pending = [feed.read(ctx, 'bot'), feed.read(ctx, 'bot')]
  assert.equal(calls, 1)
  now += 16000
  assert.equal((await feed.read(ctx, 'bot')).agents[0].label, 'new')
  stale.resolve(events('stale'))
  await Promise.all(pending)
  assert.equal((await feed.read(ctx, 'bot')).agents[0].label, 'new')
  assert.equal(calls, 2)
})

test('older active children stay visible even if the live jobs service is unavailable', async () => {
  const events = Array.from({ length: 45 }, (_, i) => ({
    type: 'subagent/catalog', data: { childId: 'child' + i, childCreatedAt: i },
  }))
  const active = { status: 'running' }
  const ctx = {
    get() { throw new Error('registry offline') },
    agents: new Map([['bot', { session: { seq: events.length, readEvents: () => events } }], ['child1', active]]),
  }
  const feed = new ActivityFeed()
  const rows = (await feed.read(ctx, 'bot')).agents
  assert.equal(rows.length, 30)
  assert.equal(rows[0].id, 'child1')
  assert.equal(rows[1].id, 'child44')
  active.status = 'idle'
  assert.equal((await feed.read(ctx, 'bot')).agents[0].id, 'child44')
})

const list = (...todos) => ({ type: 'todo/write', data: { todos }, time: 32 })
const active = { content: '核对交付文件', status: 'in_progress' }
const done = { content: '整理数据', status: 'completed' }

test('progress survives an unrelated turn and a cold read, without suggesting it is still running', async () => {
  const events = [list(active), { type: 'turn/start' }, list(done, active)]
  const session = { inheritedEventCount: 1, get seq() { return events.length }, readEvents: (from, to) => events.slice(from, to) }
  const agent = { status: 'running', session }
  const ctx = { agents: new Map([['bot', agent]]), sessionQuery: { readSession: async () => ({ events, inheritedEventCount: 1 }) } }
  const feed = new ActivityFeed()
  const read = async () => (await feed.read(ctx, 'bot')).progress
  assert.equal((await read()).running, true)
  agent.status = 'idle'
  assert.equal((await read()).running, false)
  agent.status = 'running'
  events.push({ type: 'turn/end' }, { type: 'turn/start' })
  const previous = await read()
  assert.equal(previous.running, false)
  assert.equal(previous.completed, 1)
  assert.equal(previous.items[1].text, active.content)
  ctx.agents.clear()
  assert.deepEqual(await read(), previous)
  events.push(list())
  assert.equal(await read(), null)
  events.length = 1
  assert.equal(await read(), null)
})

test('checklist is bounded around the first active step, hides secrets and never revives invalid snapshots', () => {
  const events = [list(...Array(61).fill(done), active, { ...active, content: 'API_KEY=SECRET', note: 'SECRET' },
    { content: 'https://example.org/?token=SECRET', status: 'pending' })]
  const { progress } = projectEvents(events, 'bot')
  assert.equal(progress.items.length, 30)
  assert.equal(progress.completed, 61)
  assert.equal(progress.total, 64)
  assert.equal(progress.offset, 34)
  assert.equal(progress.items.at(-3).text, active.content)
  assert.equal(progress.items.at(-2).text, null)
  assert.doesNotMatch(JSON.stringify(progress), /SECRET/)
  assert.equal(projectEvents([...events, list({ status: 'unknown' })], 'bot').progress, null)
})

test('presented regular files take priority and successful patches retire moved and deleted paths', () => {
  const events = []
  function ok(name, args, isError = false) {
    const callId = String(events.length)
    events.push({ type: 'tool/call', data: { callId, name, arguments: JSON.stringify(args) } },
      { type: 'tool/result', time: events.length + 1, data: { message: { toolCallId: callId, isError } } })
  }
  ok('write', { file_path: '周报 #1.md' })
  events.push({ type: 'deliverables/presented', time: 3, data: { files: [
    { path: '/work/周报 #1.md', description: 'SECRET' }, { path: 'SECRET' }, null,
  ] } })
  ok('write', { file_path: 'temp' })
  ok('write', { file_path: 'old' })
  ok('apply_patch', { input: '*** Delete File: temp\n*** Update File: old\n*** Move to: new' })
  ok('apply_patch', { input: '*** Delete File: new' }, true)
  const { outputs } = projectEvents(events, 'bot', 30, '/work')
  assert.deepEqual(outputs.map(row => [row.label, row.tool]), [['/work/周报 #1.md', 'present'], ['new', 'apply_patch']])
  assert.doesNotMatch(JSON.stringify(outputs), /SECRET/)
})

test('rc.4 foreground commands never reappear as background jobs, including through live registry polling', async () => {
  const events = []
  const jobs = []
  for (const [id, args] of [['foreground', {}], ['explicit', { run_in_background: false, description: 'safe' }],
    ['background', { run_in_background: true }], ['legacy', null]]) {
    const data = { jobId: id, owner: 'bot', kind: 'bash', toolCall: { callId: id } }
    if (args) events.push({ type: 'tool/call', data: { name: 'bash', callId: id,
      arguments: JSON.stringify({ command: 'python3 SECRET', ...args }) } })
    events.push({ type: 'job/registered', data }, { type: 'job/settled', data: { ...data, status: 'completed' } },
      { type: 'tool/result', data: { message: { toolCallId: id } } })
    jobs.push({ ...data, id, label: 'python3 SECRET', status: 'completed' })
  }
  const ctx = { sessionQuery: { readSession: () => ({ events }) }, get: () => ({ list: () => jobs }) }
  for (const rows of [projectEvents(events, 'bot'), await new ActivityFeed().read(ctx, 'bot')]) {
    assert.deepEqual(rows.jobs.map(row => row.id), ['background', 'legacy'])
    assert.doesNotMatch(JSON.stringify(rows), /SECRET|foreground|explicit/)
  }
})

test('a foreground call promoted to the background stays visible after the tool returns', () => {
  const job = { jobId: 'j', owner: 'bot', kind: 'bash', toolCall: { callId: 'c' } }
  const events = [{ type: 'tool/call', data: { callId: 'c', name: 'bash', arguments: '{"command":"sleep 3"}' } },
    { type: 'job/registered', data: job }]
  assert.deepEqual(projectEvents(events, 'bot').jobs, [])
  events.push({ type: 'tool/result', data: { message: { toolCallId: 'c' } } })
  assert.equal(projectEvents(events, 'bot').jobs[0].id, 'j')
  events.push({ type: 'job/settled', data: { ...job, status: 'completed' } })
  assert.equal(projectEvents(events, 'bot').jobs[0].status, 'completed')
})

test('a checklist follows children from its own turn and retains the completion receipt after unloading', async () => {
  const events = [{ type: 'turn/start' }, list(active), { type: 'subagent/catalog', data: { childId: 'review' } },
    { type: 'turn/end' }]
  const agents = new Map([['review', { status: 'running' }], ['later', { status: 'running' }]])
  const ctx = { agents, sessionQuery: { readSession: () => ({ events }) } }
  const feed = new ActivityFeed()
  assert.equal((await feed.read(ctx, 'bot')).progress.collaborating, true)
  agents.delete('review')
  events.push({ type: 'turn/start' }, { type: 'subagent/catalog', data: { childId: 'later' } },
    { type: 'user/message', data: { source: { kind: 'subagent-settled', senderSessionId: 'review', stopReason: 'completed', summary: 'SECRET' } } })
  const result = await feed.read(ctx, 'bot')
  assert.equal(result.progress.collaborating, false)
  assert.equal(result.agents.find(row => row.id === 'review').status, 'completed')
  assert.doesNotMatch(JSON.stringify(result), /SECRET/)
})

test('background integrity checks identify the program without exposing file arguments', () => {
  const data = { jobId: 'sum', owner: 'bot', kind: 'bash', label: 'shasum -a 256 SECRET.csv' }
  const { jobs } = projectEvents([{ type: 'job/registered', data }], 'bot')
  assert.equal(jobs[0].label, 'shasum')
  assert.doesNotMatch(JSON.stringify(jobs), /SECRET/)
})

test('the recent operations strip is scoped to the checklist turn, bounded and free of arguments and output', async () => {
  const events = [{ type: 'turn/start', time: 1000 }, list(active)]
  function tool(name, failed = false) {
    const callId = 'id' + events.length
    events.push({ type: 'tool/call', data: { name, callId, arguments: 'SECRET' } })
    events.push({ type: 'tool/result', time: 1100 + events.length, data: { message: { toolCallId: callId, isError: failed, content: 'SECRET' } } })
  }
  tool('bash')
  tool('read')
  tool('personal_bot_connector_save')
  tool('apply_patch')
  tool('pwsh', true)
  events.push(list(done))
  tool('job_output')
  events.push({ type: 'deliverables/presented', time: 7200, data: { files: [{ path: '/out.md' }] } })
  const session = { get seq() { return events.length }, readEvents: () => events }
  const bot = { session, status: 'running' }
  const feed = new ActivityFeed()
  const read = async () => (await feed.read({ agents: new Map([['bot', bot]]) }, 'bot')).progress.trace
  const live = await read()
  assert.equal(live.active, true)
  assert.ok(live.quietMinutes >= 2)
  assert.deepEqual(live.recent.map(row => row.kind), ['delivered', 'job', 'command', 'write', 'read'])
  assert.equal(live.recent[2].failed, true)
  assert.doesNotMatch(JSON.stringify(live), /SECRET|connector|out.md/)
  bot.status = 'idle'
  assert.equal((await read()).elapsed, undefined)
  events.push({ type: 'turn/end', time: 8200 })
  const completed = await read()
  assert.equal(completed.elapsed, 7)
  assert.equal(completed.quietMinutes, undefined)
  assert.equal(completed.active, false)
  events.push({ type: 'turn/start', time: 9000 })
  tool('write')
  assert.deepEqual(await read(), completed)
  events.push(list(active))
  assert.deepEqual((await read()).recent, [])
})

test('a pending command stops showing when the call settles or its turn is no longer active', async () => {
  const events = [{ type: 'turn/start', time: 1000 }, list(active),
    { type: 'tool/call', data: { name: 'bash', callId: 'c', arguments: 'SECRET' } }]
  const session = { get seq() { return events.length }, readEvents: () => events }
  const bot = { session, status: 'running' }
  const feed = new ActivityFeed()
  const read = async () => (await feed.read({ agents: new Map([['bot', bot]]) }, 'bot')).progress.trace
  assert.equal((await read()).commandPending, true)
  bot.status = 'idle'
  assert.equal((await read()).commandPending, undefined)
  bot.status = 'running'
  events.push({ type: 'tool/result', time: 2000, data: { message: { toolCallId: 'c' } } })
  const trace = await read()
  assert.equal(trace.commandPending, undefined)
  assert.equal(trace.recent[0].kind, 'command')
})

test('reading back an output does not duplicate it as a source across different path spellings', () => {
  const events = []
  for (const [i, path] of ['in.txt', 'out.md', '/work/out.md', '/other/out.md'].entries()) {
    events.push({ type: 'tool/call', data: { name: 'read', callId: String(i), arguments: JSON.stringify({ file_path: path }) } },
      { type: 'tool/result', data: { message: { toolCallId: String(i) } } })
  }
  events.push({ type: 'deliverables/presented', seq: 12, data: { files: [{ path: '/work/out.md' }] } })
  const snapshot = projectEvents(events, 'bot', 30, '/work')
  assert.deepEqual(snapshot.sources.map(item => item.label), ['in.txt', '/other/out.md'])
  assert.equal(snapshot.outputs[0].delivery.seq, 12)
})
