import test from 'node:test'
import assert from 'node:assert/strict'
import { CloudComputer, sshArgs } from '../src/host/cloud.js'
import { Confirmations } from '../src/host/personal.js'

const target = { host: 'server.example.org', port: 22, user: 'dsh-xixi', key: 'id_ed25519' }
const agent = { id: 'xixi' }
const attachments = { saveImage: async ({ data }) => ({ bytes: data.length }) }

function setup() {
  const writes = []
  const state = { cloud: target, takeover: false }
  const confirmations = new Confirmations()
  const cloud = new CloudComputer({ read: () => state }, confirmations, async (_, action) => {
    if (action.type === 'observe') return { image: 'aGk=', window: 'Editor', windowId: '15' }
    writes.push(action)
    return { dispatched: true }
  })
  const observe = () => cloud.bot(agent, { type: 'observe' }, undefined, attachments)
  return { cloud, state, writes, confirmations, observe }
}

test('SSH has fixed arguments, a dedicated identity, no forwarding, and no root or password fields', () => {
  const args = sshArgs(target)
  assert.ok(args.includes('-oStrictHostKeyChecking=yes'))
  assert.ok(args.includes('-oBatchMode=yes'))
  assert.ok(args.includes('-oClearAllForwardings=yes'))
  assert.deepEqual(args.slice(-3), ['dsh-xixi@server.example.org', 'python3', '-'])
  for (const patch of [{ host: '-bad' }, { user: 'root' }, { user: 'user@remote' },
    { port: 0 }, { key: '../config' }, { password: 'unused' }]) assert.throws(() => sshArgs({ ...target, ...patch }))
})

test('every remote gesture needs a separate image and confirmation, and reports dispatch, not task success', async () => {
  const { cloud, writes, observe, confirmations } = setup()
  const { frame_id, attachment } = await observe()
  assert.equal(attachment.bytes, 2)
  const input = { type: 'click', x: 15, y: 9, frame_id }
  const work = cloud.bot(agent, input)
  assert.equal(writes.length, 0)
  confirmations.settle(confirmations.list()[0].id, true)
  assert.equal((await work).decision, 'DISPATCHED')
  assert.deepEqual(writes, [{ type: 'click', x: 15, y: 9, window: 'Editor', windowId: '15' }])
  await assert.rejects(cloud.bot(agent, input))
  assert.equal(writes.length, 1)
})

test('takeover aborts queued commands, blocks the bot and keeps owner viewing available', async () => {
  const { cloud, state, writes, confirmations, observe } = setup()
  const work = cloud.bot(agent, { type: 'run', command: 'pwd' })
  assert.equal(confirmations.list().length, 1)
  state.takeover = true
  cloud.interrupt()
  await assert.rejects(work)
  assert.equal(confirmations.list().length, 0)
  await assert.rejects(observe(), /owner control/)
  await assert.rejects(cloud.bot(agent, { type: 'run', command: 'pwd' }))
  await assert.rejects(cloud.owner({ type: 'run', command: 'pwd' }))
  assert.equal((await cloud.owner({ type: 'observe' })).window, 'Editor')
  assert.equal(writes.length, 0)
})

test('changed destinations, out-of-bounds gestures and unexpected owners cannot redirect approvals', async () => {
  const { cloud, state, confirmations, writes } = setup()
  await assert.rejects(cloud.owner({ type: 'key', key: 'Tab' }))
  await assert.rejects(cloud.bot(agent, { type: 'click', x: -1, y: 99 }))
  const work = cloud.bot(agent, { type: 'run', command: 'pwd' })
  state.cloud = { ...target, host: 'different.example.org' }
  confirmations.settle(confirmations.list()[0].id, true)
  await assert.rejects(work)
  assert.equal(writes.length, 0)
})

test('connection checks use a fixed non-capturing probe and recheck takeover after SSH', async () => {
  const { cloud, state, writes, confirmations } = setup()
  cloud.run = async (server, input) => {
    writes.push([server, input])
    return { ok: true, ready: false, missing: ['Xvfb'], extra: 'private data' }
  }
  const request = { type: 'check', command: 'ignored', target: { host: 'example.invalid' } }
  assert.deepEqual(await cloud.bot(agent, request), { online: true, desktopReady: false, missing: ['Xvfb'] })
  assert.deepEqual(writes, [[target, { type: 'probe' }]])
  assert.equal(confirmations.list().length, 0)
  assert.equal(cloud.frame, null)
  state.takeover = true
  await assert.rejects(cloud.bot(agent, request))
  assert.equal(writes.length, 1)
  state.takeover = false
  cloud.run = async () => {
    state.takeover = true
    return { ok: true, ready: true, missing: [] }
  }
  await assert.rejects(cloud.bot(agent, request))
})

test('a replaced connection rejects obsolete owner input and late frames, including reconnects to the same address', async () => {
  const { cloud, state } = setup()
  state.takeover = true
  state.cloudSession = 'first'
  let calls = 0
  cloud.run = async () => {
    calls++
    state.cloudSession = 'second'
    return { image: 'old' }
  }
  await assert.rejects(cloud.owner({ type: 'observe', cloudSession: 'first' }), /CHANGED/)
  for (const action of [{ type: 'click', x: 1, y: 1 }, { type: 'type', text: 'abc' }, { type: 'start' }]) {
    await assert.rejects(cloud.owner({ ...action, cloudSession: 'first' }), /CHANGED/)
    await assert.rejects(cloud.owner(action), /CHANGED/)
  }
  assert.equal(calls, 1)
  cloud.run = async () => ({ image: 'new' })
  assert.equal((await cloud.owner({ type: 'observe', cloudSession: 'second' })).image, 'new')
})

test('an interrupted observation cannot save an obsolete screenshot as a model attachment', async () => {
  const { cloud, state } = setup()
  cloud.run = async () => {
    state.takeover = true
    cloud.interrupt()
    return { image: 'aGk=', window: 'Editor', windowId: '15' }
  }
  let saved = false
  await assert.rejects(cloud.bot(agent, { type: 'observe' }, undefined, { async saveImage() { saved = true } }))
  assert.equal(saved, false)
  assert.equal(cloud.frame, null)
})

test('owner keystrokes need a pinned window and cannot overlap another viewer write', async () => {
  const { cloud, state } = setup()
  state.takeover = true
  const sent = []
  const gate = Promise.withResolvers()
  cloud.run = async (_, action) => { sent.push(action); return gate.promise }
  const input = { type: 'key', key: 'Return' }
  for (const ownerWindow of [undefined, 0, '', '0', '-2', '1+1', '12345678901234567']) {
    await assert.rejects(cloud.owner({ ...input, ownerWindow }), /FOCUS/)
  }
  const pending = cloud.owner({ ...input, ownerWindow: '123' })
  await assert.rejects(cloud.owner({ type: 'click', x: 1, y: 3 }), /BUSY/)
  assert.deepEqual(sent, [{ ...input, ownerFrame: true, ownerWindow: '123' }])
  gate.resolve({ dispatched: false })
  await assert.rejects(pending, /FOCUS/)
  await assert.rejects(cloud.owner({ type: 'type', text: 'sample', ownerWindow: '123' }), /FOCUS/)
  assert.equal(sent.length, 2)
})

test('owner scroll accepts either both coordinates or neither and right click uses validated pixels', async () => {
  const { cloud, state, writes } = setup()
  state.takeover = true
  for (const point of [{ x: 35 }, { y: 30 }, { x: 1280, y: 300 }, { x: 10, y: -1 }]) {
    await assert.rejects(cloud.owner({ type: 'scroll', delta: 1, ...point }))
  }
  await assert.rejects(cloud.owner({ type: 'right_click', x: 120, y: 900 }))
  const actions = [{ type: 'scroll', x: 640, y: 300, delta: -3 }, { type: 'scroll', delta: 6 },
    { type: 'right_click', x: 300, y: 650 }]
  for (const action of actions) await cloud.owner(action)
  assert.deepEqual(writes, actions.map(action => ({ ...action, ownerFrame: true })))
})

test('agent right click and positioned scroll still require fresh observations and individual approval', async () => {
  const { cloud, writes, observe, confirmations } = setup()
  for (const gesture of [{ type: 'right_click', x: 3, y: 5 }, { type: 'scroll', x: 420, y: 721, delta: 3 }]) {
    const { frame_id } = await observe()
    const input = { ...gesture, frame_id, ownerWindow: '99' }
    const result = cloud.bot(agent, input)
    const [request] = confirmations.list()
    assert.deepEqual(JSON.parse(request.body), gesture)
    confirmations.settle(request.id, true)
    assert.equal((await result).decision, 'DISPATCHED')
    assert.deepEqual(writes.at(-1), { ...gesture, window: 'Editor', windowId: '15' })
    await assert.rejects(cloud.bot(agent, input), /STALE_FRAME/)
  }
})

test('agent wheel direction uses positive ticks, rejects conflicting formats and preserves signed legacy inputs', async () => {
  const { cloud, writes, observe, confirmations } = setup()
  const { frame_id } = await observe()
  const input = { type: 'scroll', x: 950, y: 580, direction: 'down', ticks: 3, frame_id }
  for (const invalid of [{ ticks: undefined }, { direction: undefined }, { direction: 'left' }, { ticks: -3 }, { ticks: 11 },
    { ticks: 0 }, { ticks: 2.5 }, { x: undefined }, { y: undefined }, { delta: 3 }]) {
    await assert.rejects(cloud.bot(agent, { ...input, ...invalid }), /INVALID_SCROLL/)
    assert.equal(confirmations.list().length, 0)
    assert.equal(writes.length, 0)
  }
  for (const direction of ['down', 'up']) {
    const task = cloud.bot(agent, { ...input, direction, frame_id: (await observe()).frame_id })
    const [prompt] = confirmations.list()
    assert.equal(JSON.parse(prompt.body).delta, direction === 'down' ? 3 : -3)
    confirmations.settle(prompt.id, true)
    await task
  }
  assert.deepEqual(writes.map(entry => entry.delta), [3, -3])
})
