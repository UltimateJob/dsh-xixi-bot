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
    find, writes,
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
