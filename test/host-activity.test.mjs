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
