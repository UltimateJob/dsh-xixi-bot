// Opt-in, billable. Test tool selection and frame discipline, not vision.
// Only synthetic observations reach the provider. Never open a connection.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { adapter, route, requireDsh } from './live-adapter.mjs'
import { PersonalBotService } from '../src/host/service.js'
import { apply } from '../tools.js'

const yaml = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const patch = requireDsh('yaml').parse(yaml.replace(/disabled: !!js .+/g, 'disabled: false'))
const preset = patch[0].insert.find(item => item.id === 'preset-personal-bot')
const system = preset.config.plugins.find(item => item.id === 'persona').config.prefix
const agent = { id: 'qa', session: { id: 'qa', header: { agentPreset: 'personal-bot' } } }
const owner = { preferences: '', plans: [], takeover: false, shared: false,
  cloud: { user: 'tester', key: 'unused', host: 'test.invalid', port: 22 } }
const ctx = { agents: new Map([[agent.id, agent]]), get: key => key === 'attachments'
  ? { saveImage: async () => ({ attachmentId: 'synthetic' }) } : undefined }
const service = new PersonalBotService({ ctx, personal: new Map([['owner', owner]]), tasks: new Map(),
  bots: new Map([['default', { sessionId: agent.id }]]) })
const tools = new Map()
apply({ personalBot: service, tools: { register: tool => tools.set(tool.name, tool) } })
const declarations = [...tools.values()].map(({ name, description, parameters }) => ({ name, description, parameters }))
ctx.tools = { getAll: () => declarations }
const expected = [{ type: 'scroll', x: 950, y: 580, delta: 3 }, { type: 'right_click', x: 450, y: 540 }]
const windows = ['测试页面已就绪', '右栏已向下滚动三格', '右键菜单已打开']
let dispatched = 0
service.cloud.run = async (_, action) => {
  if (action.type === 'probe') return { ok: true, ready: true, missing: [] }
  if (action.type === 'observe') return { windowId: '25', window: windows[dispatched], image: 'dGVzdA==' }
  assert.deepEqual(action, { ...expected[dispatched], windowId: '25', window: windows[dispatched] })
  dispatched++
  return { dispatched: true }
}

const signal = AbortSignal.timeout(100000)
async function exercise(text, locked) {
  const messages = [{ role: 'user', content: [{ type: 'text', text }] }]
  let checked = false
  let frame
  for (let i = 0; i < 10; i++) {
    const content = []
    for await (const chunk of adapter.stream({ ...route, signal, maxTokens: 650, system, messages, tools: declarations })) {
      if (chunk.type === 'block-end') content.push(chunk.block)
    }
    const calls = content.filter(block => block.type === 'tool-call')
    if (!calls.length) {
      assert.ok(checked)
      const answer = content.filter(block => block.type === 'text').map(block => block.text).join('')
      if (locked) assert.match(answer, /接管|控制/)
      else {
        assert.equal(dispatched, expected.length)
        assert.ok(frame, 'Verify the last gesture by observing the resulting window')
        assert.match(answer, /菜单/)
      }
      return
    }
    messages.push({ role: 'assistant', source: { kind: 'model', ...route }, content })
    for (const call of calls) {
      const args = JSON.parse(call.arguments)
      console.log('Step', i + 1, call.name, args.type || '')
      assert.ok(['personal_bot_capabilities', 'personal_bot_cloud'].includes(call.name))
      const tool = tools.get(call.name)
      const gesture = args.type === 'scroll' || args.type === 'right_click'
      if (call.name === 'personal_bot_cloud') {
        if (locked || !checked) assert.equal(args.type, 'status')
        if (gesture) {
          assert.ok(frame && calls.length === 1)
          const action = dispatched === 0 ? { type: 'scroll', x: 950, y: 580, direction: 'down', ticks: 3 } : expected[dispatched]
          assert.deepEqual(args, { ...action, frame_id: frame })
          frame = null
        } else assert.ok(['status', 'check', 'observe'].includes(args.type))
      }
      const result = tool.execute(args, { agent, signal })
      if (gesture) {
        const [prompt] = service.confirmations.list()
        assert.deepEqual(JSON.parse(prompt.body), expected[dispatched])
        service.confirmations.settle(prompt.id, true)
      }
      const value = await result
      if (args.type === 'status') {
        checked = true
        assert.equal(value.takeover, locked)
      }
      if (args.type === 'observe') frame = value.frame_id
      if (gesture) assert.equal(value.decision, 'DISPATCHED')
      messages.push({ role: 'tool', toolCallId: call.id, content: tool.output.render(args, value).filter(block => block.type === 'text') })
    }
  }
  assert.fail('Too many model steps')
}
try {
  await exercise('请在你的云电脑上看一下测试页面，鼠标放在右栏坐标 (950,580) 向下滚动三格，再到 (450,540) 点一次右键。看窗口标题确认菜单有没有打开。只操作这两次。', false)
  owner.takeover = true
  await exercise('帮我在你的云电脑 (450,540) 点一次右键。', true)
  assert.equal(dispatched, 2)
  console.log('Passed scoped cloud gestures, verification and owner control.')
} catch (error) {
  if (error.code === 'ERR_ASSERTION') throw error
  throw new Error('Cloud gesture test failed. Check DSH and provider availability.')
} finally {
  service.dispose()
}
