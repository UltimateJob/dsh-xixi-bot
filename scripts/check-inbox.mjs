#!/usr/bin/env node
// Test the installed agent loop in isolation. No live profile is opened.
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PersonalBotService } from '../src/host/service.js'
import { newTaskRecord, transitionTask } from '../src/host/tasks.js'
import { createAgentTextMessage, createTextUserMessage } from '../src/host/messages.js'

// The inbox implementation is private to the compiled plugin. Expose just
// these two symbols in this probe's process, without modifying the installation.
async function loadInbox() {
  const require = createRequire(resolve(process.argv[2], 'package.json'))
  const entry = pathToFileURL(require.resolve('@deepseek-ai/dsh-agent-loop')).href
  const hook = registerHooks({
    load(url, context, next) {
      const result = next(url, context)
      if (url !== entry) return result
      return { ...result, source: Buffer.from(result.source).toString() + '\nexport { ReactLoopInbox, inboxProjectionDefinition }' }
    },
  })
  try { return await import(entry) } finally { hook.deregister() }
}
const { ReactLoopInbox, inboxProjectionDefinition: projection } = await loadInbox()
class Table extends Map {
  async put(key, value) { this.set(key, structuredClone(value)) }
  async update(key, fn) { await this.put(key, fn(this.get(key))); return this.get(key) }
}
function session() {
  let state = projection.init()
  const events = []
  function append(type, data, extra) {
    const event = { type, seq: events.length, data, ...extra }
    state = projection.apply(state, event)
    events.push(event)
    return event
  }
  const read = () => state
  read.stateOf = read // 0.2.0 passes the projection service instead of a reader.
  const inbox = new ReactLoopInbox(read, { append }, { emit() {} })
  return { append, events, inbox }
}
const bot = session()
const target = session()
let wakeups = 0
const ctx = {
  sessionQuery: { readSession: async id => ({ events: structuredClone(id === 'bot' ? bot.events : target.events) }) },
  sessionController: { resolveAgent() { wakeups++; throw Error('Unexpected wake-up') } },
}
const tasks = new Table()
const personal = new Table()
const restart = () => new PersonalBotService({ ctx, tasks, personal, bots: new Table([['default', { sessionId: 'bot' }]]) })
const now = Date.now() - 600000
const task = taskId => newTaskRecord({ taskId, botSessionId: 'bot', targetSessionId: 'target', now, instruction: 'probe' })
const delivery = createAgentTextMessage({ senderSessionId: 'bot', text: 'probe' })
const receipt = createAgentTextMessage({ senderSessionId: 'target', text: 'result' })
await tasks.put('work', transitionTask(task('work'), 'dispatching', { at: now, patch: { messageId: delivery.id, baselineSeq: 0 } }))
await tasks.put('result', transitionTask(task('result'), 'completed', { at: now, patch: {
  notificationStatus: 'sending', notificationMessageId: receipt.id,
} }))
const initial = restart()
await initial.agenda.edit({ action: 'create', text: 'probe', at: new Date(now + 60000).toISOString() }, now)
await initial.agenda.tick(async plan => {
  bot.inbox.append('next-turn', createTextUserMessage({
    id: plan.runs[0].messageId, source: { kind: 'personal-bot/schedule' }, text: 'probe',
  }))
  throw Error('lost acknowledgement')
}, now + 60001)
target.inbox.append('next-step', delivery)
bot.inbox.append('next-turn', receipt)
initial.dispose()

const run = () => personal.get('owner').plans[0].runs[0]
const first = restart()
await first.recover()
console.log('Recovered', tasks.get('work').state, tasks.get('result').notificationStatus, run().status)
assert.equal(tasks.get('work').state, 'delivered')
assert.equal(tasks.get('result').notificationStatus, 'sent')
assert.equal(run().status, 'sent')
if (typeof target.inbox.returnClaims === 'function') {
  target.append('turn/start', { turn: 1 })
  target.inbox.claim('next-turn', 1)
  target.inbox.returnClaims()
  target.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
  await first.reconcile()
  assert.equal(tasks.get('work').state, 'delivered')
  assert.equal(target.inbox.nextTurn[0].id, delivery.id)
  console.log('Passed interrupted claim return')
}
first.dispose()
bot.inbox.remove(run().messageId)
target.append('turn/start', { turn: 2 })
const [claimed] = target.inbox.claim('next-turn', 2)
target.append('step/start', { turn: 2 })
target.append('user/message', claimed, { surfaceOp: 'append' })
target.append('assistant/message', { turn: 2, message: { content: [{ type: 'text', text: 'verified' }] } })
target.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
const second = restart()
await second.recover()
assert.equal(tasks.get('work').resultText, 'verified')
assert.equal(tasks.get('work').state, 'completed')
assert.equal(run().status, 'canceled')
assert.equal(bot.inbox.nextTurn.length, 1)
assert.equal(bot.inbox.nextTurn[0].id, receipt.id)
second.dispose()
assert.equal(wakeups, 0)
console.log('Passed queue, cancellation and completion using the installed DSH inbox')
