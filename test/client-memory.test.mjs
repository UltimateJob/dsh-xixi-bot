import test from 'node:test'
import assert from 'node:assert/strict'
import { createActivity } from '../src/client/activity.cjs'
import locales from '../src/client/memory-locales.cjs'

// The memory card only uses state hooks. Exercise its real event handlers
// without depending on a browser or a second copy of the host's React.
function render(data) {
  const hooks = []
  let i, tree
  const React = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, ...props, children: children.flat() }),
    useState(initial) {
      const slot = i++
      if (slot >= hooks.length) hooks.push(initial)
      return [hooks[slot], value => { hooks[slot] = value }]
    },
  }
  const { Memory } = createActivity(React)
  const writes = []
  const state = { data, request: async change => { writes.push(change); return true } }
  function draw() {
    i = 0
    tree = Memory({ state, t: key => key })
  }
  function *nodes(node) {
    if (node == null || node === false) return
    yield node
    for (const child of node.children || []) yield *nodes(child)
  }
  function find(label) {
    return [...nodes(tree)].find(node => node.type === 'button' && (node.title === label || node.children.includes(label)))
  }
  draw()
  return {
    find, writes, draw,
    search(value) {
      const input = [...nodes(tree)].find(node => node['aria-label'] === 'memory.search')
      input.onChange({ target: { value } })
      draw()
    },
    async click(label) { await find(label).onClick(); draw() },
    visible: text => [...nodes(tree)].includes(text),
  }
}

test('summary remains prominent and automatic long-term entries are disclosed on demand', async () => {
  const ui = render({
    recentMemory: { source: 'bot', updatedAt: 1234, text: 'Briefing finished' },
    memories: [{ id: 'one', text: 'Use bullet points', updatedAt: 1, source: 'local' }],
  })
  assert.equal(ui.visible('Briefing finished'), true)
  assert.equal(ui.visible('Use bullet points'), false)
  assert.equal(ui.find('memory.long')['aria-expanded'], false)
  await ui.click('memory.long')
  assert.equal(ui.visible('Use bullet points'), true)
  await ui.click('memory.options')
  await ui.click('memory.clear')
  assert.deepEqual(ui.writes, [])
  await ui.click('memory.confirm')
  assert.deepEqual(ui.writes, [{ action: 'clearRecent', updatedAt: 1234 }])
  await ui.click('memory.options')
  await ui.click('memory.pause')
  assert.deepEqual(ui.writes.at(-1), { action: 'autoMemory', value: false })
})

test('long and multiline memory previews always expand to the unmodified text', async () => {
  for (const text of ['一\n二\n三\n四', '🌊'.repeat(85)]) {
    const ui = render({ recentMemory: { source: 'bot', updatedAt: 123, text } })
    assert.equal(ui.visible(text), false)
    await ui.click('memory.expand')
    assert.equal(ui.visible(text), true)
    await ui.click('memory.collapse')
    assert.equal(ui.visible(text), false)
  }
})

test('pausing retains explicit notes and the menu can turn automatic memory back on', async () => {
  const ui = render({ autoMemory: false, memories: [{ id: 'a', text: 'Existing note', updatedAt: 2 }] })
  assert.equal(ui.visible('memory.paused'), true)
  assert.equal(ui.visible('Existing note'), true)
  await ui.click('memory.options')
  assert.equal(ui.find('memory.clear'), undefined)
  await ui.click('memory.resume')
  assert.deepEqual(ui.writes, [{ action: 'autoMemory', value: true }])
  assert.deepEqual(Object.keys(locales.zh), Object.keys(locales.en))
})

test('legacy excerpts stay outside the summary and unreviewed notes have a separate owner view', async () => {
  const view = render({
    recentMemory: { source: 'local', text: '你有自己的电脑吗？', updatedAt: 1 },
    memories: [{ source: 'local', text: 'old note', updatedAt: 1, id: 'old' }],
    memoryStatus: { phase: 'pending' },
  })
  assert.equal(view.visible('你有自己的电脑吗？'), false)
  assert.equal(view.visible('memory.pending'), true)
  assert.equal(view.find('memory.long')['aria-expanded'], false)
  await view.click('memory.long')
  assert.equal(view.visible('memory.legacy · 1'), true)
  assert.equal(view.visible('memory.review'), true)
})

test('local long-term search normalizes width, case and word order without sending queries', async () => {
  const texts = ['API 周报', 'API only', '周报 only', '日志', '偏好']
  const data = { memories: texts.map((text, i) => ({ id: String(i), text, updatedAt: 1 })), recentNoteIds: ['0'] }
  const ui = render(data)
  ui.search('  周报   ａｐＩ ')
  assert.ok(ui.visible('API 周报'))
  assert.ok(ui.visible('1 / 5'))
  assert.ok(!ui.visible('周报 only'))
  ui.search('hidden')
  assert.ok(ui.visible('memory.noMatch'))
  ui.search('')
  await ui.click('API 周报')
  assert.ok(ui.visible('memory.linked'))
  data.memories = []
  ui.draw()
  assert.ok(ui.visible('memory.removed'))
  assert.equal(ui.find('feed.save'), undefined)
  assert.deepEqual(ui.writes, [])
})

test('clear all requires a supported host, explicit confirmation and an unchanged revision including zero', async () => {
  const data = { hasHiddenSummary: true }
  const ui = render(data)
  await ui.click('memory.options')
  assert.equal(ui.find('memory.clearAll'), undefined)
  data.memoryRevision = 0
  ui.draw()
  await ui.click('memory.clearAll')
  assert.ok(ui.find('connectors.form.cancel').autoFocus)
  await ui.click('connectors.form.cancel')
  await ui.click('memory.options')
  await ui.click('memory.clearAll')
  data.memoryRevision++
  ui.draw()
  assert.ok(ui.visible('memory.changed'))
  assert.ok(ui.find('memory.confirm').disabled)
  await ui.click('memory.confirm')
  assert.deepEqual(ui.writes, [])
  await ui.click('connectors.form.cancel')
  await ui.click('memory.options')
  await ui.click('memory.clearAll')
  await ui.click('memory.confirm')
  assert.deepEqual(ui.writes, [{ action: 'clearMemories', memoryRevision: 1 }])
})

test('only confirmed preference writes show a long-term save acknowledgement', () => {
  const view = (phase, preference) => render({ memoryStatus: { phase, preference } })
  assert.equal(view('updated', 'saved').visible('memory.saved'), true)
  assert.equal(view('updated').visible('memory.saved'), false)
  assert.equal(view('updated', 'unchanged').visible('memory.unchanged'), true)
  assert.equal(view('pending', 'saved').visible('memory.saved'), false)
})
