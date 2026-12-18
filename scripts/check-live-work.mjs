// Billable opt-in test. Real DSH tool definitions and model, isolated event log,
// one fixture file, no general filesystem, shell, connector or cloud access.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adapter, route, requireDsh } from './live-adapter.mjs'
import { PersonalBotService } from '../src/host/service.js'
import { apply } from '../tools.js'
import locales from '../src/client/locales.cjs'

const yaml = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const patch = requireDsh('yaml').parse(yaml.replace(/disabled: !!js .+/g, 'disabled: false'))
const preset = patch[0].insert.find(item => item.id === 'preset-personal-bot')
const system = preset.config.plugins.find(item => item.id === 'persona').config.prefix + '\nCurrent working directory: /qa'
const file = '核对报告.md'
const virtualPath = '/qa/' + file
const events = []
const session = {
  id: 'qa', header: { agentPreset: 'personal-bot', cwd: '/qa' },
  get seq() { return events.length },
  append(type, data) { events.push({ seq: events.length, type, time: Date.now(), data }) },
  readEvents: (start, end) => events.slice(start, end),
}
const agent = { id: session.id, status: 'running', session }
const agents = new Map([[agent.id, agent]])
agents.turnBoundaryOf = () => ({ openTurnStartSeq: 3, lastTurn: 2 })
const workspaceRegistry = { list: () => [{ id: 'qa', path: '/qa', title: 'QA', sessionIds: ['qa'] }] }
const service = new PersonalBotService({
  ctx: { agents, workspaceRegistry }, bots: new Map([['default', { sessionId: agent.id }]]), tasks: new Map(), personal: new Map(),
})
const definitions = new Map()
const tools = { register: tool => definitions.set(tool.name, tool) }
apply({ personalBot: service, tools })
await requireDsh('@deepseek-ai/dsh-tool-todo').apply({ tools, sessionProjections: { register() {} } },
  { allowParallelInProgress: true, reminder: { enabled: false } })
let onResult
function checkFile(path) {
  assert.ok([file, './' + file, virtualPath].includes(path), 'Only the fixture file is permitted')
}
requireDsh('@deepseek-ai/dsh-tool-present').apply({
  agents, tools,
  workingDirectory: { ensure: () => '/qa' },
  fs: {
    resolve(path) { checkFile(path); return virtualPath },
    processPath: path => path,
    lstat(path) { checkFile(path); return { type: 'file' } },
    stat(path) { checkFile(path); return { type: 'file' } },
  },
  on(name, listener) { if (name === 'tools/result') onResult = listener },
}, { maxFiles: 1 })
const read = { name: 'read', description: 'Read a text file in the workspace.',
  parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } }
const declarations = [...definitions.values(), read].map(({ name, parameters, description }) => ({ name, parameters, description }))
const messages = [{ role: 'user', content: [{ type: 'text', text: locales.zh['step.prompt'] +
  ' 原始要求是核对报告中的两项费用和总额是否一致，一致就把报告文件交给我，并在答复中告诉我总额。确保清单状态同步。' }] }]
const signal = AbortSignal.timeout(90000)
const fixture = await mkdtemp(join(tmpdir(), 'xixi-checklist-'))
try {
  await writeFile(join(fixture, file), '# 费用\n材料费 46 元，交通费 37 元，总计 83 元。')
  session.append('turn/start', { turn: 1 })
  await definitions.get('todo_write').execute({ todos: [
    { content: '生成核对报告.md', status: 'completed' },
    { content: '检查核对报告.md 金额并交付文件', status: 'in_progress' },
  ] }, { agent })
  session.append('turn/end', { turn: 1 })
  session.append('turn/start', { turn: 2 })
  let inspected = false
  let delivered = false
  let answer = ''
  for (let i = 0; i < 8; i++) {
    const content = []
    for await (const chunk of adapter.stream({ ...route, signal, maxTokens: 900, system, messages, tools: declarations })) {
      if (chunk.type === 'block-end') content.push(chunk.block)
    }
    const calls = content.filter(block => block.type === 'tool-call')
    if (!calls.length) {
      answer = content.filter(block => block.type === 'text').map(block => block.text).join('')
      break
    }
    messages.push({ role: 'assistant', source: { kind: 'model', ...route }, content })
    if (i === 0) assert.equal(calls[0].name, 'personal_bot_agenda')
    const checkedBeforeTurn = inspected
    for (const call of calls) {
      const args = JSON.parse(call.arguments)
      console.log('Step', i + 1, call.name)
      const exec = { agent, signal, callId: call.id }
      let text
      if (call.name === 'read') {
        checkFile(args.file_path)
        text = await readFile(join(fixture, file), 'utf8')
        inspected = true
      } else {
        assert.ok(['personal_bot_agenda', 'personal_bot_workspaces', 'todo_write', 'present'].includes(call.name))
        if (call.name === 'personal_bot_agenda') assert.equal(args.operation, 'progress')
        if (call.name === 'present') {
          assert.ok(checkedBeforeTurn && !delivered)
          assert.equal(args.files.length, 1)
          checkFile(args.files[0].path)
          delivered = true
        }
        const tool = definitions.get(call.name)
        const value = await tool.execute(args, exec)
        onResult(exec, { isError: false })
        if (call.name === 'personal_bot_agenda' && i === 0) assert.equal(value.progress.completed, 1)
        text = tool.output.render(args, value)[0].text
      }
      messages.push({ role: 'tool', toolCallId: call.id, content: [{ type: 'text', text }] })
    }
  }
  session.append('turn/end', { turn: 2 })
  const { progress, outputs } = await service.feed.read(service.ctx, agent.id)
  assert.ok(progress?.total >= 1 && progress.completed === progress.total && !progress.running)
  assert.deepEqual(outputs.map(item => [item.tool, item.label]), [['present', virtualPath]])
  assert.match(answer, /83/)
  console.log('Passed checklist recovery, fixture read, verified total, one native delivery and completed checklist.')
} catch (error) {
  if (error.code === 'ERR_ASSERTION') throw error
  throw new Error('Live work test failed. Check provider availability and DSH version.')
} finally {
  service.dispose()
  await rm(fixture, { recursive: true, force: true })
}
