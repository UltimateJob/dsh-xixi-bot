import assert from 'node:assert/strict'
import test from 'node:test'
import { createClock } from '../src/client/plans.cjs'
import translations from '../src/client/plans-locales.cjs'
import { createPersonalControls } from '../src/client/personal.cjs'
import constants from '../src/client/constants.cjs'

const now = Date.parse('2026-12-27T17:57:32Z')

test('the host calendar drives shortcuts and catches invalid dates and ambiguous daylight changes', () => {
  const clock = createClock('Asia/Shanghai')
  assert.deepEqual(clock.dates(now), {
    today: '2026-12-28', tomorrow: '2026-12-29', week: '2027-01-04', max: '2027-12-29',
    startDay: '2026-12-28', startTime: '02:15',
  })
  assert.equal(clock.at('2026-12-28', '01:57', now).error, 'future')
  assert.equal(clock.at('2026-12-28', '01:58', now).due, Date.parse('2026-12-27T17:58:00Z'))
  assert.equal(clock.at('2027-02-30', '08:30', now).error, 'invalid')
  assert.equal(clock.at('2027-12-29', '02:00', now).error, 'limit')
  const ny = createClock('America/New_York')
  assert.equal(ny.at('2027-03-14', '02:30', now).error, 'dst')
  assert.equal(ny.at('2027-11-07', '01:30', now).error, 'dst')
  assert.equal(ny.at('2027-03-14', '03:30', now).due, Date.parse('2027-03-14T07:30:00Z'))
  assert.equal(ny.dates(Date.parse('2027-01-01T04:59:03Z')).startDay, '2027-01-01')
  assert.deepEqual(Object.keys(translations.en), Object.keys(translations.zh))
})

// Render the panel's actual handlers with just the state hooks it consumes.
function render(plans = [], planEditing = false) {
  const hooks = []
  let index, tree
  const React = {
    Fragment: 'fragment',
    createElement(type, props, ...children) { return { type, ...props, tag: type, children: children.flat() } },
    useState(initial) {
      const slot = index++
      if (slot >= hooks.length) hooks.push(initial)
      return [hooks[slot], value => { hooks[slot] = value }]
    },
  }
  const calls = []
  const state = {
    data: { zone: 'Asia/Shanghai', plans, planEditing }, busy: false,
    async request(input) { calls.push(input); return !state.fail },
  }
  const t = key => {
    if (key.startsWith('schedule.')) assert.ok(translations.en[key], key)
    return key
  }
  const { Controls } = createPersonalControls(React)
  index = 0
  const panel = Controls({ state, t, page: 'plans' }).children.find(node => typeof node?.type === 'function')
  assert.ok(panel)
  const Plans = panel.type
  hooks.length = 0
  function draw() {
    index = 0
    tree = Plans({ state, t })
  }
  function *walk(node) {
    if (node == null || node === false) return
    yield node
    for (const child of node.children || []) yield *walk(child)
  }
  const all = () => [...walk(tree)]
  const field = key => all().find(node => node.type === key)
  const button = key => all().find(node => node.tag === 'button' &&
    (node['aria-label'] === key || node.children.includes(key)))
  draw()
  return {
    calls, state, field, button,
    text: () => all().filter(value => typeof value === 'string'),
    async click(key) {
      const action = button(key)
      assert.ok(action && !action.disabled, key)
      await action.onClick()
      draw()
    },
    change(key, value) { field(key).onChange({ target: { value } }); draw() },
    async submit() { await field('form').onSubmit({ preventDefault() {} }); draw() },
  }
}

test('empty agenda starts collapsed, then validates, cancels and saves in the host zone', async t => {
  t.mock.method(Date, 'now', () => now)
  const ui = render()
  assert.equal(ui.field('form'), undefined)
  assert.ok(ui.text().includes('schedule.empty'))
  assert.ok(ui.text().includes('Asia/Shanghai'))
  await ui.click('schedule.create')
  assert.equal(ui.button('schedule.save').disabled, true)
  ui.change('textarea', '   ')
  assert.ok(ui.text().includes('schedule.required'))
  ui.change('textarea', 'Read the brief')
  ui.change('time', '01:35')
  assert.ok(ui.text().includes('schedule.future'))
  await ui.submit()
  assert.deepEqual(ui.calls, [])
  await ui.click('schedule.tomorrow')
  assert.equal(ui.field('date').value, '2026-12-29')
  await ui.click('plan.daily')
  assert.equal(ui.button('plan.daily')['aria-pressed'], true)
  await ui.click('schedule.cancel')
  assert.equal(ui.field('form'), undefined)
  await ui.click('schedule.create')
  assert.equal(ui.field('textarea').value, '')
  assert.equal(ui.button('plan.once')['aria-pressed'], true)
  await ui.click('schedule.week')
  await ui.click('plan.weekly')
  ui.change('time', '09:35')
  ui.change('textarea', '  Review tasks  ')
  ui.state.fail = true
  await ui.submit()
  assert.equal(ui.field('textarea').value, '  Review tasks  ')
  ui.state.fail = false
  await ui.submit()
  assert.equal(ui.field('form'), undefined)
  assert.deepEqual(ui.calls.at(-1), { action: 'create', text: 'Review tasks', at: '2027-01-04T01:35:00.000Z', repeat: 'weekly' })
})

test('the agenda sorts upcoming runs, distinguishes history, and confirms deletion separately', async t => {
  t.mock.method(Date, 'now', () => now)
  const base = { enabled: true, repeat: 'daily', last: 'waiting', due: now + 60000 }
  const ui = render([
    { ...base, id: 'late', text: 'Late', due: now + 120000 },
    { ...base, id: 'early', text: 'Early' },
    { ...base, id: 'pause', text: 'Paused', enabled: false, due: now - 1 },
    { ...base, id: 'draft', text: 'Draft', enabled: false, last: 'draft' },
    { ...base, id: 'done', text: 'Past', enabled: false, repeat: 'once', last: 'sent', lastAt: now - 2000 },
  ])
  const words = ui.text()
  assert.ok(words.indexOf('Early') < words.indexOf('Late'))
  assert.ok(words.includes('schedule.overdue'))
  assert.ok(words.includes('plan.sent'))
  assert.equal(words.filter(key => key === 'schedule.resume').length, 1)
  await ui.click('plan.pause')
  await ui.click('plan.enable')
  await ui.click('schedule.resume')
  await ui.click('schedule.remove')
  await ui.click('schedule.cancel')
  assert.equal(ui.calls.length, 3)
  await ui.click('schedule.remove')
  await ui.click('schedule.confirm')
  assert.deepEqual(ui.calls, [
    { action: 'enable', id: 'early', value: false },
    { action: 'enable', id: 'draft', value: true },
    { action: 'enable', id: 'pause', value: true },
    { action: 'remove', id: 'early' },
  ])
})

test('an existing draft is edited inline in the host zone, even at capacity, without enabling it', async t => {
  t.mock.method(Date, 'now', () => now)
  const base = { text: 'Review', enabled: false, last: 'draft', revision: 4, repeat: 'weekly', due: now + 3600000 }
  const ui = render(Array.from({ length: 50 }, (_, i) => ({ ...base, id: String(i) })), true)
  assert.equal(ui.button('schedule.create').disabled, true)
  await ui.click('schedule.edit')
  assert.equal(ui.field('time').value, '02:57')
  assert.equal(ui.field('textarea').value, 'Review')
  assert.ok(ui.text().includes('schedule.inactive'))
  ui.change('textarea', '  Updated  ')
  await ui.click('schedule.tomorrow')
  ui.state.fail = true
  await ui.submit()
  assert.equal(ui.field('textarea').value, '  Updated  ')
  ui.state.fail = false
  await ui.submit()
  assert.deepEqual(ui.calls.at(-1), { action: 'reschedule', revision: 4, id: '0',
    at: '2026-12-28T18:57:00.000Z', repeat: 'weekly', text: 'Updated' })
  assert.equal(ui.field('form'), undefined)
})

test('polling a concurrent change preserves unsaved input and prevents stale writes', async t => {
  t.mock.method(Date, 'now', () => now)
  const plan = { id: '1', text: 'One', enabled: true, last: 'waiting', repeat: 'daily', due: now + 3600000 }
  const ui = render([plan], true)
  await ui.click('schedule.edit')
  plan.revision = 1
  ui.change('textarea', 'Keep me')
  assert.ok(ui.text().includes('schedule.changed'))
  assert.equal(ui.button('schedule.update').disabled, true)
  await ui.submit()
  assert.equal(ui.calls.length, 0)
  assert.equal(ui.field('textarea').value, 'Keep me')
  await ui.click('schedule.cancel')
  await ui.click('plan.pause')
  assert.deepEqual(ui.calls.at(-1), { action: 'enable', revision: 1, id: '1', value: false })
  assert.equal(render([plan]).button('schedule.edit'), undefined)
})

test('delivery, turn completion and interrupted history stay distinct', async t => {
  t.mock.method(Date, 'now', () => now)
  const runs = ['finished', 'interrupted', 'sent'].map((status, i) => ({
    messageId: String(i), status, at: now - 60000 * (i + 1), due: now - 60000 * (i + 1),
  }))
  const plan = { id: '1', text: 'Review', enabled: true, last: 'sent', lastAt: runs[0].at,
    repeat: 'daily', due: now + 3600000, runs }
  const ui = render([plan], true)
  for (const key of ['schedule.finished', 'schedule.interrupted', 'plan.sent', 'schedule.verify']) {
    assert.ok(ui.text().includes(key), key)
  }
  assert.equal(render([{ ...plan, repeat: 'once', enabled: false }], true).button('schedule.edit'), undefined)
})

test('forms keep UUIDs in Web contexts with only getRandomValues', () => {
  const crypto = { getRandomValues: bytes => bytes.fill(255) }
  assert.equal(constants.submissionId(crypto), 'ffffffff-ffff-4fff-bfff-ffffffffffff')
  assert.equal(constants.submissionId({}), undefined)
})

test('a plan form with a lost acknowledgement notices saved or deleted plans before retry', async t => {
  t.mock.method(Date, 'now', () => now)
  const ui = render([], true)
  ui.state.data.planRemovalRevision = 0
  await ui.click('schedule.create')
  ui.change('textarea', 'Weekly report')
  ui.state.fail = true
  await ui.submit()
  const change = ui.calls[0]
  assert.equal(change.planRemovalRevision, 0)
  ui.state.data.plans.push({ id: change.requestId, text: change.text, due: Date.parse(change.at), enabled: true, repeat: 'once', last: 'waiting' })
  ui.change('textarea', 'Updated draft')
  assert.ok(ui.text().includes('schedule.received'))
  await ui.submit()
  ui.state.data.plans.pop()
  ui.state.data.planRemovalRevision++
  ui.change('textarea', 'Keep this draft')
  assert.ok(ui.text().includes('schedule.removed'))
  assert.equal(ui.field('textarea').value, 'Keep this draft')
  await ui.submit()
  assert.equal(ui.calls.length, 1)
})

test('retrying an ambiguous creation keeps the request ID, reopening starts a fresh one', async t => {
  t.mock.method(Date, 'now', () => now)
  const ui = render([], true)
  await ui.click('schedule.create')
  ui.change('textarea', 'Read my calendar')
  ui.state.fail = true
  await ui.submit()
  ui.state.fail = false
  await ui.submit()
  assert.match(ui.calls[0].requestId, /^[0-9a-f-]{36}$/)
  assert.equal(ui.calls[0].requestId, ui.calls[1].requestId)
  await ui.click('schedule.create')
  ui.change('textarea', 'A different plan')
  await ui.submit()
  assert.notEqual(ui.calls[2].requestId, ui.calls[1].requestId)
})
