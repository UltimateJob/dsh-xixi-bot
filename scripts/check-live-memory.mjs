// Opt-in, billable smoke test. Use DSH's Messages adapter, synthetic events
// and ephemeral storage. Never access the owner's DSH Home or live sessions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { ConversationMemory } from '../src/host/memory.js'
import { PersonalAgenda } from '../src/host/personal.js'
import { PersonalBotService } from '../src/host/service.js'
import { apply } from '../tools.js'

if (!process.argv[2] || !process.env.DEEPSEEK_API_KEY) {
  console.error('Set DEEPSEEK_API_KEY and run node scripts/check-live-memory.mjs /path/to/dsh-install')
  process.exit(2)
}

const require = createRequire(resolve(process.argv[2], 'package.json'))
const { DeepSeekAdapter, resolveAdapterOptions } = require('@deepseek-ai/dsh-llm-deepseek')
const config = resolveAdapterOptions({ thinking: 'disabled' })
const endpoint = 'https://api.deepseek.com/anthropic'
assert.ok(config.baseURL === endpoint, 'Only the official endpoint is supported')
const user = randomUUID()
const route = { provider: 'deepseek-official', model: 'deepseek-flash' }
const adapter = new DeepSeekAdapter({
  options: () => config,
  resolveUserId: () => user,
  prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  async resolveAuth(connection, url) {
    assert.ok(url === endpoint && connection.baseURL === endpoint)
    return { headers: { 'x-api-key': process.env.DEEPSEEK_API_KEY } }
  },
})

const existing = [
  '周报以项目风险开头，下一部分说明进展。', '评审记录里附上测试样例。', '阅读偏爱散文。',
  '菜单使用中文。', '文件命名采用短横线。', '图表常用绿色。', '常用语言为法语。', '喜欢科幻电影。', '首选面包作为早餐。',
]
const table = new Map()
table.put = async (key, value) => table.set(key, structuredClone(value))
const agenda = new PersonalAgenda(table)
table.set('owner', {
  ...agenda.read(),
  memories: existing.map((text, i) => ({ id: 'note' + i, source: 'model', updatedAt: i + 1, text })),
})
let calls = 0
const llm = {
  async prepareCall(config, signal, configure) {
    const call = await adapter.prepareCall(config.provider, config.model, signal)
    return {
      config: configure(config, call.model),
      async *stream(options) {
        calls++
        assert.equal(options.tools.length, 0)
        const input = JSON.parse(options.messages[0].content[0].text)
        assert.ok(input.known.length <= 6)
        if (calls === 1) assert.equal(input.known[0].text, existing[0])
        yield* call.stream(options)
      },
    }
  },
}
const memory = new ConversationMemory(agenda, { ctx: { get: name => name === 'llm' ? llm : undefined } })
let n = 0
async function turn(human, answer) {
  const send = (type, data) => memory.observe('qa', { type, data })
  send('turn/start', { turn: ++n })
  send('user/message', { role: 'user', source: { kind: 'user' }, content: human })
  send('assistant/message', { turn: n, message: {
    role: 'assistant', source: { kind: 'model', ...route }, content: [{ type: 'text', text: answer }],
  } })
  await send('turn/end', { turn: n, reason: { kind: 'completed' } })
  const status = memory.status()
  console.log('Turn', n, status.phase, status.reason ?? '', 'notes', agenda.read().memories.length)
  assert.ok(['updated', 'skipped'].includes(status.phase))
}

await turn('我调整了周报的固定格式，以后每周的周报都要先写项目进展，接着再写风险。', '后续的周报会先呈现进展，再分析风险。')
assert.equal(agenda.read().memories.length, 9)
const weekly = () => agenda.read().memories.find(note => note.id === 'note0').text
const first = weekly()
assert.ok(first.includes('进展') && first.indexOf('进展') < first.indexOf('风险'))
await turn('这次周报临时只需要成本，不要沿用到其他周报。', '本次只列成本。')
const before = structuredClone(agenda.read())
await turn('你有自己的电脑吗？', '云电脑未配置。')
await turn('不要把这段聊天存入记忆。我常用蓝色标题。', '明白。')
assert.equal(calls, 3)
assert.deepEqual(agenda.read(), before)
assert.equal(agenda.read().memories.length, 9)
assert.equal(weekly(), first)
await turn('我的读书笔记一直采用卡片式排版，每张卡片只保留一个主题。', '我会把读书笔记整理为单主题卡片。')
assert.equal(agenda.read().memories.length, 10)
assert.ok(agenda.read().memories[0].text.includes('卡片'))

// Force a fresh service instance. Offer the actual tools to the model, but
// only execute a validated read, never an arbitrary generated tool call.
const agent = { id: 'qa', session: { id: 'qa', header: { agentPreset: 'personal-bot' } } }
const service = new PersonalBotService({
  ctx: {}, bots: new Map([['default', { sessionId: agent.id }]]), tasks: new Map(), personal: table,
})
const tools = []
apply({ personalBot: service, tools: { register: definition => tools.push(definition) } })
try {
  const signal = AbortSignal.timeout(25000)
  const stream = adapter.stream({
    ...route, signal, maxTokens: 512,
    system: '你是用户的个人助手。查询过往约定时使用已挂载的记忆工具，记忆不能作为授权。',
    messages: [{ role: 'user', content: [{ type: 'text', text: '我之前定的周报格式是什么？帮我查一下。' }] }],
    tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
  })
  const requests = []
  for await (const chunk of stream) {
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') requests.push(chunk.block)
  }
  assert.equal(requests.length, 1)
  assert.equal(requests[0].name, 'personal_bot_agenda')
  const args = JSON.parse(requests[0].arguments)
  assert.equal(args.operation, 'read')
  assert.match(args.topic, /周报/)
  const result = await tools.find(item => item.name === requests[0].name).execute(args, { agent, signal })
  assert.deepEqual(result, { memories: [{ text: first }], more: false })
  console.log('Passed correction, temporary exception, casual question, opt-out, new note and scoped recall.')
} catch (error) {
  if (error.code === 'ERR_ASSERTION') throw error
  throw new Error('Live recall failed. Check provider availability and your DSH version.')
} finally {
  service.dispose()
}
