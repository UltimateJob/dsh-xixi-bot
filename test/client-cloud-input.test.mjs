import test from 'node:test'
import assert from 'node:assert/strict'
import { inputQueue, pointer, shortcut } from '../src/client/cloud-input.cjs'
import { request } from '../src/client/cloud.cjs'
import { setTimeout as wait } from 'node:timers/promises'

test('the remote canvas maps resized and boundary clicks into the display', () => {
  const rect = { left: 10, top: 20, width: 640, height: 400 }
  assert.deepEqual(pointer({ clientX: 330, clientY: 220 }, rect), { type: 'click', x: 640, y: 400 })
  assert.deepEqual(pointer({ clientX: 650, clientY: 420 }, rect), { type: 'click', x: 1279, y: 799 })
  assert.equal(pointer({}, { width: 0 }), undefined)
})

test('keyboard shortcuts leave composition, local paste and printable text to native input', () => {
  for (const event of [{ key: '字' }, { key: 'a' }, { key: 'Enter', nativeEvent: { isComposing: true } },
    { key: 'Backspace', keyCode: 229 }, { key: 'v', metaKey: true }, { key: 'v', ctrlKey: true }]) {
    assert.equal(shortcut(event), undefined)
  }
  assert.equal(shortcut({ key: 'l', metaKey: true }), 'ctrl+l')
  assert.equal(shortcut({ key: 'ArrowLeft', shiftKey: true }), 'shift+Left')
  assert.equal(shortcut({ key: 'Enter' }), 'Return')
  assert.equal(shortcut({ key: 'Backspace' }), 'BackSpace')
})

function build(overrides) {
  const events = []
  const { promise: complete, resolve } = Promise.withResolvers()
  const q = inputQueue({
    claim: async () => true,
    dispatch: async input => { events.push(input); return { image: 'updated' } },
    frame: () => {}, busy: active => { if (!active) resolve() },
    fail: error => events.push(error.message),
    ...overrides,
  })
  return { q, events, complete }
}

test('a stalled cloud response stops queued input without replay, including a stalled image body', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const atBody of [false, true]) {
    const started = Promise.withResolvers()
    const sent = []
    const fetch = async (path, { signal, body }) => {
      sent.push(JSON.parse(body).type)
      const stall = () => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        started.resolve()
      })
      return atBody ? { ok: true, json: stall } : stall()
    }
    const { q, complete, events } = build({ dispatch: (input, signal) => request(input, signal, fetch) })
    q.push({ type: 'click', x: 8, y: 12 }, true)
    q.push({ type: 'key', key: 'Return' }, true)
    await started.promise
    t.mock.timers.tick(22000)
    await complete
    assert.equal(q.active(), false)
    assert.deepEqual(sent, ['click'])
    assert.deepEqual(events, ['TIMEOUT'])
  }
})

test('closing the viewer cancels its request without reporting a timeout', async () => {
  const controller = new AbortController()
  const result = request({ type: 'observe' }, controller.signal, async (path, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
})

test('click takes control first and serializes text, paste and keys received before the first frame', async () => {
  const owner = Promise.withResolvers()
  const { q, events, complete } = build({ claim: () => owner.promise })
  const click = { type: 'click', x: 80, y: 42 }
  assert.equal(q.push({ type: 'type', text: 'idle' }, false), false)
  q.push(click, false)
  for (const text of ['Hello ', '世', '界']) q.push({ type: 'type', text }, false)
  q.push({ type: 'key', key: 'Return' }, false)
  assert.deepEqual(events, [])
  owner.resolve(true)
  await complete
  assert.deepEqual(events, [click, { type: 'type', text: 'Hello 世界' }, { type: 'key', key: 'Return' }])
})

test('no queued input survives a denied takeover, failure, or transfer back to the bot', async () => {
  for (const error of ['TAKEOVER', 'OFFLINE']) {
    const { q, events, complete } = build({ claim: async () => {
      if (error === 'OFFLINE') throw new Error(error)
      return false
    } })
    q.push({ type: 'focus' }, false)
    q.push({ type: 'type', text: 'never sent' }, false)
    await complete
    assert.deepEqual(events, [error])
  }
  const { q, events } = build()
  q.push({ type: 'type', text: 'cancel' }, true)
  q.clear()
  await wait(65)
  assert.deepEqual(events, [])
})

test('rapid local keystrokes are coalesced without replay after an uncertain dispatch', async () => {
  const sent = []
  const { q, events, complete } = build({ dispatch: async input => { sent.push(input); throw new Error('OFFLINE') } })
  for (const text of ['汐', '汐', ' 42']) q.push({ type: 'type', text }, true)
  q.push({ type: 'key', key: 'Return' }, true)
  await complete
  assert.deepEqual(sent, [{ type: 'type', text: '汐汐 42' }])
  assert.deepEqual(events, ['OFFLINE'])
})

test('double-click is sent once and a following key flushes a pending single click', async () => {
  const click = { type: 'click', x: 230, y: 90 }
  const { q, events, complete } = build()
  q.push(click, false, 1)
  q.push({ ...click, x: 232 }, false, 2)
  q.push(click, false, 1)
  q.push({ type: 'key', key: 'Tab' }, false)
  await complete
  assert.deepEqual(events, [{ ...click, type: 'double_click' }, click, { type: 'key', key: 'Tab' }])
})

test('a single click is cancellable, and a late second click cannot replay the first', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const click = { type: 'click', x: 90, y: 120 }
  const { q, events, complete } = build()
  q.push(click, true, 1)
  q.clear()
  q.push(click, true, 1)
  t.mock.timers.tick(259)
  await Promise.resolve()
  assert.deepEqual(events, [])
  t.mock.timers.tick(1)
  await complete
  q.push(click, true, 2)
  assert.deepEqual(events, [click, click])
})

test('scrolls only coalesce over the same position and a context click can take control', async () => {
  const first = { type: 'scroll', delta: 3, x: 95, y: 630 }
  const second = { ...first, x: 810 }
  const context = { type: 'right_click', x: 107, y: 139 }
  const { q, events, complete } = build()
  assert.ok(q.push(context, false))
  for (const action of [first, first, second]) q.push(action, false)
  await complete
  assert.deepEqual(events, [context, { ...first, delta: 6 }, second])
})
