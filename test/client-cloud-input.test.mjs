import test from 'node:test'
import assert from 'node:assert/strict'
import { inputQueue, pointer, shortcut } from '../src/client/cloud-input.cjs'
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
