import test from 'node:test'
import assert from 'node:assert/strict'
import { createDesktopSession, desktopCall, mapImagePoint } from '../src/host/desktop.js'

function session() {
  let clock = 1000
  let sequence = 0
  const desktop = createDesktopSession({ now: () => clock, id: () => `id-${++sequence}` })
  return { desktop, tick: (ms) => { clock += ms } }
}

const AREA = { imageWidth: 960, imageHeight: 540, originX: 120, originY: 80, width: 1440, height: 810 }

test('an image point maps to desktop coordinates through the captured area', () => {
  // The brief's worked example: (720, 216) of a 960x540 image in a 1440x810 area at (120, 80).
  assert.deepEqual(mapImagePoint({ x: 720, y: 216 }, AREA), { x: 1200, y: 404 })
  assert.equal(mapImagePoint({ x: 2000, y: 10 }, AREA), null)
  assert.equal(mapImagePoint({ x: 1, y: 1 }, { imageWidth: 0, imageHeight: 1, width: 1, height: 1 }), null)
})

test('actions planned on the latest observation are executed once, with their desktop point', () => {
  const { desktop } = session()
  const seen = desktop.observe({ app: 'Numbers', window: 'Sales', summary: 'chart selected', area: AREA })
  assert.equal(seen.revision, 1)
  assert.equal(seen.windowChanged, false)
  const commit = desktop.commit({
    callId: 'call_A',
    frameId: seen.frame.id,
    actions: [
      { id: 'a1', type: 'click', x: 720, y: 216 },
      { id: 'a2', type: 'type', text: 'hello' },
      { id: 'a1', type: 'click', x: 720, y: 216 },
    ],
  })
  assert.deepEqual(commit.decisions.map((entry) => entry.decision), ['EXECUTE', 'EXECUTE', 'DUPLICATE'])
  assert.deepEqual(commit.decisions[0].mapped, { x: 1200, y: 404 })
})

test('a moved screen, an interrupt, and a stale revision stop old actions', () => {
  const { desktop } = session()
  const first = desktop.observe({ app: 'Numbers', window: 'Sales', summary: 'menu open', area: AREA })
  const second = desktop.observe({ app: 'Numbers', window: 'Sales', summary: 'dialog appeared', area: AREA })
  assert.equal(second.windowChanged, false)
  // Planned on the older frame: the screen moved on.
  assert.equal(desktop.commit({ frameId: first.frame.id, actions: [{ id: 'old', type: 'click', x: 1, y: 1 }] }).decisions[0].decision, 'REPLAN')

  desktop.commit({ callId: 'in-flight', frameId: second.frame.id, actions: [{ id: 'sent', type: 'key', key: 'Escape' }] })
  const stopped = desktop.interrupt('put the legend on the right instead')
  assert.equal(stopped.revision, 2)
  assert.equal(stopped.paused, true)
  assert.equal(desktop.report().frameId, null)
  assert.equal(desktop.commit({ frameId: second.frame.id, actions: [{ id: 'queued', type: 'click', x: 1, y: 1 }] }).decisions[0].decision, 'DROP')

  desktop.resume()
  assert.equal(desktop.commit({ frameId: second.frame.id, actions: [{ id: 'stale', type: 'click', x: 1, y: 1, revision: 1 }] }).decisions[0].decision, 'DROP')
  for (const revision of [undefined, 2]) {
    assert.equal(desktop.commit({ frameId: second.frame.id, actions: [{ type: 'click', x: 1, y: 1, revision }] }).decisions[0].decision, 'REPLAN')
  }
  const fresh = desktop.observe({ app: 'Numbers', window: 'Sales', area: AREA })
  assert.equal(desktop.commit({ frameId: fresh.frame.id, actions: [{ id: 'fresh', type: 'click', x: 1, y: 1, revision: 2 }] }).decisions[0].decision, 'EXECUTE')
  // A result that arrives after an interrupt is never treated as confirmed.
  assert.equal(desktop.result({ callId: 'in-flight', ok: true, summary: 'menu opened' }).status, 'result-unconfirmed')
  assert.equal(desktop.result({ callId: 'never', ok: true }).status, 'result-unconfirmed')
})

test('observations made during an interruption cannot authorize actions after handback', () => {
  const { desktop } = session()
  desktop.interrupt('Owner has control')
  const { frame } = desktop.observe({ app: 'Editor', window: 'Notes', area: AREA })
  desktop.resume()
  assert.equal(desktop.report().frameId, null)
  const action = { type: 'key', key: 'Tab' }
  assert.equal(desktop.commit({ frameId: frame.id, actions: [action] }).decisions[0].decision, 'REPLAN')
})

test('credentials and system settings are blocked, outbound and sensitive actions wait for the user', () => {
  const { desktop } = session()
  let seen = desktop.observe({ app: 'Keychain Access', window: 'login', summary: 'keys' })
  assert.equal(desktop.commit({ frameId: seen.frame.id, actions: [{ id: 'k', type: 'click', x: 1, y: 1 }] }).decisions[0].decision, 'BLOCK')

  seen = desktop.observe({ app: 'Mail', window: 'New message', summary: 'draft', area: AREA })
  const asked = desktop.commit({ frameId: seen.frame.id, actions: [{ id: 'send', type: 'key', key: 'Enter' }, { id: 'del', type: 'click', x: 1, y: 1, sensitive: true }, { id: 'nope', type: 'launch' }] })
  assert.deepEqual(asked.decisions.map((entry) => entry.decision), ['ASK_USER', 'ASK_USER', 'BLOCK'])
  const after = desktop.release(asked.callId, seen.frame.id, { id: 'send', type: 'key', key: 'Enter' })
  assert.equal(after.decision, 'EXECUTE')
  // A click without a usable point never runs.
  assert.equal(desktop.commit({ frameId: seen.frame.id, actions: [{ id: 'blind', type: 'click' }] }).decisions[0].decision, 'BLOCK')
})

test('the report carries the counts and the commit-to-result timings', () => {
  const { desktop, tick } = session()
  const seen = desktop.observe({ app: 'Numbers', window: 'Sales', summary: 'chart' })
  desktop.commit({ callId: 'c1', frameId: seen.frame.id, actions: [{ id: 'a', type: 'key', key: 'Escape' }] })
  tick(150)
  const first = desktop.result({ callId: 'c1', ok: true, summary: 'menu closed' })
  assert.equal(first.latencyMs, 150)
  assert.equal(first.status, 'verified')
  desktop.commit({ callId: 'c2', frameId: seen.frame.id, actions: [{ id: 'b', type: 'key', key: 'Escape' }] })
  tick(50)
  desktop.result({ callId: 'c2', ok: false, summary: 'nothing changed' })
  const report = desktop.report()
  assert.equal(report.counts.executed, 2)
  assert.equal(report.counts.results, 2)
  // Nearest-rank percentiles: with two samples both land on the slower one.
  assert.deepEqual(report.latencyMs, { samples: 2, p50: 150, p95: 150 })
  assert.ok(report.timeline.some((event) => event.kind === 'result' && event.ok === false))
  assert.equal(desktopCall(desktop, { operation: 'reset' }).revision, 1)
  assert.throws(() => desktopCall(desktop, { operation: 'nope' }), /unknown operation/)
})

test('invalid points are blocked before approval and scaled edge pixels stay inside the display', () => {
  const area = { imageWidth: 1280, imageHeight: 800, width: 640, height: 400, originX: -640, originY: 10 }
  assert.deepEqual(mapImagePoint({ x: 1279, y: 799 }, area), { x: -1, y: 409 })
  assert.equal(mapImagePoint({ x: null, y: null }, area), null)
  assert.equal(mapImagePoint({ x: 1, y: 1 }, { ...area, originY: Infinity }), null)
  const { desktop } = session()
  const frameId = desktop.observe({ app: 'Editor', area }).frame.id
  const invalid = { id: 'reused', type: 'right_click', x: 1280, y: 40, sensitive: true }
  assert.equal(desktop.commit({ frameId, actions: [invalid] }).decisions[0].decision, 'BLOCK')
  assert.equal(desktop.commit({ frameId, actions: [{ ...invalid, x: 10 }] }).decisions[0].decision, 'ASK_USER')
})

test('an owner response is bound to its round, frame and exact action and consumed even on mismatch', () => {
  const { desktop } = session()
  const frameId = desktop.observe({ app: 'Editor', area: AREA }).frame.id
  const action = { id: 'same', type: 'type', text: 'initial', sensitive: true }
  const submit = () => desktop.commit({ frameId, actions: [action] })
  const first = submit()
  const second = submit()
  assert.throws(() => desktop.release(first.callId, frameId, { ...action, text: 'changed' }), /changed/)
  assert.throws(() => desktop.release(first.callId, frameId, action), /expired/)
  assert.throws(() => desktop.release(second.callId, 'different-frame', action), /changed/)
  assert.equal(submit().decisions[0].decision, 'ASK_USER')
  assert.throws(() => desktopCall(desktop, { operation: 'approve', action_id: 'same' }), /unknown/)
  const third = desktop.commit({ frameId, actions: [action, { ...action, sensitive: false }] })
  assert.deepEqual(third.decisions.map(d => d.decision), ['ASK_USER', 'DUPLICATE'])
  assert.equal(desktop.release(third.callId, frameId, action).decision, 'EXECUTE')
  assert.throws(() => desktop.release(third.callId, frameId, action), /expired/)
  assert.equal(submit().decisions[0].decision, 'DUPLICATE')
  assert.doesNotMatch(JSON.stringify(desktop.report()), /initial|changed/)
})

test('modified return in a messaging app needs confirmation and a fresh observation invalidates the pending gesture', () => {
  const { desktop } = session()
  const frameId = desktop.observe({ app: 'Mail', window: 'Draft' }).frame.id
  const action = { id: 'send', type: 'key', key: 'ctrl+Return' }
  const submit = desktop.commit({ frameId, actions: [action] })
  assert.equal(submit.decisions[0].decision, 'ASK_USER')
  const next = desktop.observe({ app: 'Mail', window: 'New draft' }).frame.id
  assert.equal(desktop.release(submit.callId, frameId, action).decision, 'REPLAN')
  assert.equal(desktop.commit({ frameId: next, actions: [action] }).decisions[0].decision, 'ASK_USER')
})
