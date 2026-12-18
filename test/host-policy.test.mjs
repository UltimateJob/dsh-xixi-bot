import test from 'node:test'
import assert from 'node:assert/strict'

import {
  assessTargetEligibility,
  guardVerdict,
  isOrdinaryHeader,
  isRegisteredBotCaller,
  resolveEffectivePreset,
  taskStateMatches,
} from '../src/host/policy.js'
import {
  activeTaskForTarget,
  canStartQueuedTask,
  describeTurnEnd,
  newTaskRecord,
  nextQueuedTask,
  pruneTaskRecords,
  queuedTasksForTarget,
  sendAdmissionError,
  transitionTask,
  turnEndSucceeded,
} from '../src/host/tasks.js'
import {
  buildReadResult,
  extractTextFromContent,
  formatTaskNotification,
  lastAssistantTextForTurn,
  truncateText,
  visibleMessagesFromEvents,
} from '../src/host/text.js'
import { botProfileSchema, taskRecordSchema } from '../src/host/store.js'
import { DEFAULT_LIMITS } from '../src/host/constants.js'

const botProfile = { sessionId: 'bot-session' }
const botCaller = {
  agentId: 'bot-session',
  sessionId: 'bot-session',
  origin: null,
  presetId: 'personal-bot',
}
const normalCaller = {
  agentId: 'normal-session',
  sessionId: 'normal-session',
  origin: null,
  presetId: 'standard',
}

test('effective preset prefers the recorded selection, then live composition, then header', () => {
  assert.equal(resolveEffectivePreset({ recordedPreset: 'personal-bot', composedPreset: 'x', headerPreset: 'y' }), 'personal-bot')
  assert.equal(resolveEffectivePreset({ recordedPreset: null, composedPreset: 'x', headerPreset: 'y' }), 'x')
  assert.equal(resolveEffectivePreset({ recordedPreset: null, composedPreset: null, headerPreset: 'y' }), 'y')
  assert.equal(resolveEffectivePreset({}), null)
})

test('registered Bot caller needs identity match, no subagent origin, and the personal-bot preset', () => {
  assert.equal(isRegisteredBotCaller(botCaller, botProfile), true)
  assert.equal(isRegisteredBotCaller({ ...botCaller, presetId: 'standard' }, botProfile), false)
  assert.equal(isRegisteredBotCaller({ ...botCaller, origin: 'subagent' }, botProfile), false)
  assert.equal(isRegisteredBotCaller({ ...botCaller, agentId: 'child' }, botProfile), false)
  assert.equal(isRegisteredBotCaller({ ...botCaller, sessionId: 'other' }, botProfile), false)
  assert.equal(isRegisteredBotCaller(botCaller, null), false)
  assert.equal(isRegisteredBotCaller(null, botProfile), false)
})

test('guard allows every tool for the registered Bot and keeps its own tools Bot-only', () => {
  for (const name of [
    'personal_bot_workspaces', 'personal_bot_sessions', 'personal_bot_read',
    'personal_bot_send', 'personal_bot_tasks', 'personal_bot_task_get',
    'personal_bot_connectors', 'personal_bot_connector_save', 'personal_bot_desktop',
    'ask_user_question', 'todo_write', 'bash', 'write', 'web_search', 'cua_run_code',
  ]) {
    assert.equal(guardVerdict({ toolName: name, caller: botCaller, botProfile }), null, name)
  }

  for (const name of ['personal_bot_send', 'personal_bot_read', 'personal_bot_task_get', 'personal_bot_connectors', 'personal_bot_desktop']) {
    const verdict = guardVerdict({ toolName: name, caller: normalCaller, botProfile })
    assert.equal(verdict?.code, 'PERSONAL_BOT_FORBIDDEN', name)
  }
  // A non-Bot caller is not restricted from its own unrelated tools.
  assert.equal(guardVerdict({ toolName: 'bash', caller: normalCaller, botProfile }), null)
  assert.equal(guardVerdict({ toolName: 'ask_user_question', caller: normalCaller, botProfile }), null)
  // A manual personal-bot preset session is not the registered Bot.
  const manual = { ...normalCaller, presetId: 'personal-bot' }
  assert.equal(guardVerdict({ toolName: 'personal_bot_send', caller: manual, botProfile })?.code, 'PERSONAL_BOT_FORBIDDEN')
  assert.equal(guardVerdict({ toolName: 'bash', caller: manual, botProfile }), null)
  // No calling Agent at all never reaches the management tools.
  assert.equal(guardVerdict({ toolName: 'personal_bot_send', caller: null, botProfile })?.code, 'PERSONAL_BOT_FORBIDDEN')
})

test('ordinary header excludes subagent and side origins but keeps rewind', () => {
  assert.equal(isOrdinaryHeader({}), true)
  assert.equal(isOrdinaryHeader({ origin: 'rewind' }), true)
  assert.equal(isOrdinaryHeader({ origin: 'subagent' }), false)
  assert.equal(isOrdinaryHeader({ origin: 'side' }), false)
})

test('target eligibility rejects self, Bot, archived, subagent, and out-of-scope targets', () => {
  const base = {
    callerSessionId: 'bot-session',
    registeredBotSessionId: 'bot-session',
    allowedWorkspaceIds: ['*'],
    allowedTargetSessionIds: ['*'],
  }
  const target = {
    sessionId: 'target-1',
    origin: null,
    presetId: 'standard',
    archived: false,
    exists: true,
    workspaceId: 'ws-1',
  }
  assert.deepEqual(assessTargetEligibility({ ...base, target }), { ok: true })
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, sessionId: 'bot-session' } }).code, 'PERSONAL_BOT_TARGET_SELF')
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, sessionId: 'bot-session' }, callerSessionId: 'other' }).code, 'PERSONAL_BOT_TARGET_OPERATOR')
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, presetId: 'personal-bot' } }).code, 'PERSONAL_BOT_TARGET_OPERATOR')
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, archived: true } }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, origin: 'subagent' } }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, origin: 'side' } }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, exists: false } }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, sessionId: undefined } }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  assert.equal(assessTargetEligibility({ ...base, target, allowedWorkspaceIds: ['ws-other'] }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  assert.equal(assessTargetEligibility({ ...base, target, allowedTargetSessionIds: ['target-2'] }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  assert.equal(assessTargetEligibility({ ...base, target, allowedWorkspaceIds: ['ws-1'], allowedTargetSessionIds: ['target-1'] }).ok, true)
  assert.equal(assessTargetEligibility({ ...base, target: { ...target, workspaceId: null }, allowedWorkspaceIds: ['ws-1'] }).code, 'PERSONAL_BOT_TARGET_UNAVAILABLE')
})

test('task state filter vocabulary', () => {
  assert.equal(taskStateMatches('queued', undefined), true)
  assert.equal(taskStateMatches('queued', 'active'), true)
  assert.equal(taskStateMatches('running', 'active'), true)
  assert.equal(taskStateMatches('completed', 'active'), false)
  assert.equal(taskStateMatches('completed', 'terminal'), true)
  assert.equal(taskStateMatches('unknown', 'terminal'), true)
  assert.equal(taskStateMatches('failed', 'failed'), true)
  assert.equal(taskStateMatches('failed', 'completed'), false)
})

function task(id, overrides = {}) {
  return { ...newTaskRecord({
    taskId: id,
    botSessionId: 'bot-session',
    targetSessionId: 'target-1',
    instruction: `instruction ${id}`,
    now: 1000 + id.charCodeAt(id.length - 1),
  }), ...overrides }
}

test('task records transition with a durable timeline', () => {
  const queued = task('t1')
  assert.equal(queued.state, 'queued')
  assert.equal(queued.timeline.length, 1)
  assert.equal(queued.schemaVersion, 1)
  const dispatching = transitionTask(queued, 'dispatching', { at: 2000 })
  assert.equal(dispatching.state, 'dispatching')
  assert.equal(dispatching.updatedAt, 2000)
  assert.deepEqual(dispatching.timeline.map(entry => entry.state), ['queued', 'dispatching'])
  const completed = transitionTask(dispatching, 'completed', { at: 3000, patch: { resultText: 'done' } })
  assert.equal(completed.terminalAt, 3000)
  assert.equal(completed.resultText, 'done')
  assert.equal(queued.state, 'queued')
  // The store schema must accept exactly the record shape produced here.
  assert.doesNotThrow(() => taskRecordSchema.parse(completed))
  assert.throws(() => taskRecordSchema.parse({ ...completed, state: undefined }))
})

test('Bot profile records are schema-checked', () => {
  const record = {
    id: 'default',
    name: 'DSH Xixi Bot',
    avatarKey: 'personal-bot',
    presetId: 'personal-bot',
    workspaceId: 'ws-1',
    sessionId: 'personal-bot-default',
    createdAt: new Date().toISOString(),
  }
  assert.doesNotThrow(() => botProfileSchema.parse(record))
  assert.throws(() => botProfileSchema.parse({ ...record, sessionId: 4 }))
})

test('target queues are FIFO and hold one active task at a time', () => {
  const tasks = [
    task('t4', { createdAt: 4 }),
    task('t1', { createdAt: 1 }),
    task('t3', { createdAt: 3, state: 'completed', terminalAt: 3 }),
    task('t2', { createdAt: 2 }),
  ]
  assert.deepEqual(queuedTasksForTarget(tasks, 'target-1').map(t => t.taskId), ['t1', 't2', 't4'])
  assert.equal(nextQueuedTask(tasks, 'target-1').taskId, 't1')
  const active = { ...task('a1', { createdAt: 0 }), state: 'delivered' }
  assert.equal(activeTaskForTarget([...tasks, active], 'target-1').taskId, 'a1')
  assert.equal(activeTaskForTarget(tasks, 'target-1'), null)
  assert.equal(nextQueuedTask(tasks, 'target-2'), null)
})

test('send admission enforces queue-full and hourly send limits', () => {
  const limits = { ...DEFAULT_LIMITS, maxQueuedPerTarget: 2, maxSendsPerHour: 3 }
  const now = 10_000_000
  const queued = [
    task('q1', { createdAt: now - 1000 }),
    task('q2', { createdAt: now - 900 }),
  ]
  assert.equal(sendAdmissionError({ tasks: queued, botSessionId: 'bot-session', targetSessionId: 'target-1', limits, now }), 'PERSONAL_BOT_QUEUE_FULL')
  assert.equal(sendAdmissionError({ tasks: queued, botSessionId: 'bot-session', targetSessionId: 'target-2', limits, now }), null)
  const old = [
    task('q1', { createdAt: now - 2 * 3_600_000 }),
    task('q2', { createdAt: now - 2 * 3_600_000 }),
    task('q3', { createdAt: now - 2 * 3_600_000 }),
  ]
  assert.equal(sendAdmissionError({ tasks: old, botSessionId: 'bot-session', targetSessionId: 'target-2', limits, now }), null)
  const recent = [
    task('r1', { createdAt: now - 10 }),
    task('r2', { createdAt: now - 20 }),
    task('r3', { createdAt: now - 30 }),
  ]
  assert.equal(sendAdmissionError({ tasks: recent, botSessionId: 'bot-session', targetSessionId: 'target-2', limits, now }), 'PERSONAL_BOT_LIMIT_EXCEEDED')
  // Another Bot session does not consume this Bot's quota.
  assert.equal(sendAdmissionError({ tasks: recent, botSessionId: 'bot-2', targetSessionId: 'target-2', limits, now }), null)
})

test('dispatch admission respects the global active limit', () => {
  const limits = { maxActiveTasks: 1 }
  const inFlight = { ...task('a1'), state: 'delivered' }
  const queued = { ...task('q1', { createdAt: 5 }), state: 'queued' }
  assert.equal(canStartQueuedTask({ tasks: [inFlight, queued], targetSessionId: 'target-1', limits }), false)
  assert.equal(canStartQueuedTask({ tasks: [queued], targetSessionId: 'target-1', limits }), true)
  assert.equal(canStartQueuedTask({ tasks: [queued], targetSessionId: 'target-2', limits }), false)
})

test('pruning keeps active tasks and drops expired or excess terminal tasks', () => {
  const day = 86_400_000
  const now = 100 * day
  const active = { ...task('a1'), state: 'running' }
  const recent = { ...task('c1'), state: 'completed', terminalAt: now - day }
  const old = { ...task('c2'), state: 'failed', terminalAt: now - 40 * day }
  const { keep, remove } = pruneTaskRecords([active, recent, old], { now, retentionDays: 30, maxTerminal: 10 })
  assert.deepEqual(keep.map(t => t.taskId).sort(), ['a1', 'c1'])
  assert.deepEqual(remove.map(t => t.taskId), ['c2'])
  const unnotified = { ...task('u1'), state: 'completed', terminalAt: now - 90 * day, notificationStatus: 'pending' }
  const protectedResult = pruneTaskRecords([unnotified], { now, retentionDays: 30, maxTerminal: 0 })
  assert.deepEqual(protectedResult.keep.map(t => t.taskId), ['u1'])
  assert.deepEqual(protectedResult.remove, [])
  const capped = pruneTaskRecords([
    { ...task('t1'), state: 'completed', terminalAt: now - 3 },
    { ...task('t2'), state: 'completed', terminalAt: now - 2 },
    { ...task('t3'), state: 'completed', terminalAt: now - 1 },
    { ...task('t4'), state: 'running' },
  ], { now, retentionDays: 30, maxTerminal: 2 })
  assert.deepEqual(capped.keep.map(t => t.taskId).sort(), ['t2', 't3', 't4'])
  assert.deepEqual(capped.remove.map(t => t.taskId), ['t1'])
})

test('turn end classification and descriptions', () => {
  assert.equal(turnEndSucceeded({ kind: 'completed' }), true)
  assert.equal(turnEndSucceeded({ kind: 'max-tokens' }), false)
  assert.equal(turnEndSucceeded({ kind: 'aborted', reason: { kind: 'user' } }), false)
  assert.equal(turnEndSucceeded({ kind: 'error', error: { code: 'HTTP' } }), false)
  assert.equal(turnEndSucceeded({ kind: 'blocked' }), false)
  assert.equal(describeTurnEnd({ kind: 'aborted', reason: { kind: 'user' } }), 'aborted:user')
  assert.equal(describeTurnEnd({ kind: 'error', error: { code: 'RATE' } }), 'error:RATE')
  assert.equal(describeTurnEnd({ kind: 'completed' }), 'completed')
})

test('text truncation bounds output and does not split surrogate pairs', () => {
  assert.deepEqual(truncateText('abcdef', 3), { text: 'abc', truncated: true })
  assert.deepEqual(truncateText('abc', 10), { text: 'abc', truncated: false })
  const emoji = 'a😀b'
  assert.equal(truncateText(emoji, 2).text, 'a')
  assert.deepEqual(truncateText('', 0), { text: '', truncated: false })
  assert.equal(extractTextFromContent([{ type: 'text', text: 'a' }, { type: 'reasoning', text: 'secret' }, { type: 'text', text: 'b' }]), 'a\nb')
})

const conversationEvents = [
  { type: 'system/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: 'SECRET SYSTEM PROMPT' }] } },
  { type: 'user/message', seq: 1, time: 2, data: { role: 'user', content: [{ type: 'text', text: 'please fix the tests' }] } },
  { type: 'tool/call', seq: 2, time: 3, data: { name: 'bash' } },
  { type: 'assistant/message', seq: 3, time: 4, data: { turn: 1, step: 0, message: { role: 'assistant', content: [{ type: 'text', text: 'I will look at them' }, { type: 'tool-call', callId: 'c', name: 'bash', arguments: '{}' }] } } },
  { type: 'tool/result', seq: 4, time: 5, data: { message: { role: 'tool', content: [{ type: 'text', text: 'TOOL OUTPUT SECRET' }] } } },
  { type: 'assistant/message', seq: 5, time: 6, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'done, tests fixed' }] } } },
]

test('visible messages expose only user/assistant text', () => {
  const messages = visibleMessagesFromEvents(conversationEvents)
  assert.deepEqual(messages.map(m => [m.index, m.seq, m.role, m.text]), [
    [1, 1, 'user', 'please fix the tests'],
    [2, 3, 'assistant', 'I will look at them'],
    [3, 5, 'assistant', 'done, tests fixed'],
  ])
  const serialized = JSON.stringify(messages)
  assert.equal(serialized.includes('SECRET'), false)
  assert.equal(serialized.includes('TOOL OUTPUT'), false)
})

test('reads and task results exclude internal context and replacement copies, including in search', () => {
  const replace = { op: 'replace', startSeq: 1, endSeq: 2 }
  const user = (kind, text, surfaceOp = 'append') => ({
    type: 'user/message', surfaceOp, data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] },
  })
  const assistant = (kind, text, surfaceOp = 'append') => ({
    type: 'assistant/message', surfaceOp, data: { turn: 1, message: { role: 'assistant', source: { kind }, content: text } },
  })
  const events = [
    { type: 'user/message', data: { message: { content: 'legacy' } } },
    user('user', 'human'),
    ...['runtime-context', 'skill-catalog', 'agent-message', 'personal-bot/schedule', 'unknown']
      .map(kind => user(kind, 'hidden')),
    { type: 'user/message', data: { source: { kind: 'runtime-context' }, message: { content: 'hidden' } } },
    user('user', 'hidden', replace),
    assistant('model', 'reply'),
    assistant('tool', 'hidden'),
    assistant('model', 'hidden', replace),
  ].map((event, seq) => ({ ...event, seq }))
  const options = { events, sessionId: 'target', tail: 20, limit: 10, maxReadChars: 1000 }
  assert.deepEqual(buildReadResult(options).messages.map(row => row.text), ['legacy', 'human', 'reply'])
  assert.equal(buildReadResult({ ...options, query: 'hidden' }).matchCount, 0)
  assert.equal(lastAssistantTextForTurn(events, 1), 'reply')
})

test('tail reads are bounded and newest messages win the budget', () => {
  const result = buildReadResult({
    sessionId: 'target-1',
    title: 'Target',
    events: conversationEvents,
    tail: 2,
    limit: 5,
    maxReadChars: 1000,
  })
  assert.equal(result.returned, 2)
  assert.equal(result.totalMessages, 3)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.messages.map(m => m.text), ['I will look at them', 'done, tests fixed'])
  assert.equal(JSON.stringify(result).includes('SECRET'), false)

  const tight = buildReadResult({
    sessionId: 'target-1',
    title: 'Target',
    events: conversationEvents,
    tail: 10,
    limit: 5,
    maxReadChars: 7,
  })
  assert.equal(tight.truncated, true)
  assert.equal(tight.messages.at(-1).text, 'done, t')
  assert.equal(tight.messages.at(-1).truncated, true)
  assert.ok(tight.messages.every(message => !message.text.includes('SECRET')))
})

test('query reads search only visible text and bound matches', () => {
  const result = buildReadResult({
    sessionId: 'target-1',
    title: 'Target',
    events: conversationEvents,
    query: 'tests',
    tail: 10,
    limit: 5,
    maxReadChars: 1000,
  })
  assert.equal(result.matchCount, 2)
  assert.equal(result.returned, 2)
  assert.equal(result.matches.length, 2)
  assert.ok(result.matches.every(match => match.excerpt.toLowerCase().includes('tests')))

  const secret = buildReadResult({
    sessionId: 'target-1',
    title: 'Target',
    events: conversationEvents,
    query: 'secret',
    tail: 10,
    limit: 5,
    maxReadChars: 1000,
  })
  assert.equal(secret.matchCount, 0)
  assert.equal(secret.returned, 0)

  const limited = buildReadResult({
    sessionId: 'target-1',
    title: 'Target',
    events: conversationEvents,
    query: 'the',
    tail: 10,
    limit: 1,
    maxReadChars: 1000,
  })
  assert.equal(limited.returned, 1)
  assert.equal(limited.truncated, true)
  assert.ok(limited.matchCount >= 2)
})

test('turn result extraction takes the last assistant text of the attributed turn', () => {
  const events = [
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    { type: 'assistant/message', seq: 11, data: { turn: 1, message: { content: [{ type: 'text', text: 'old turn' }] } } },
    { type: 'turn/end', seq: 12, data: { turn: 1 } },
    { type: 'turn/start', seq: 13, data: { turn: 2 } },
    { type: 'assistant/message', seq: 14, data: { turn: 2, message: { content: [{ type: 'text', text: 'first step' }] } } },
    { type: 'assistant/message', seq: 15, data: { turn: 2, message: { content: [{ type: 'tool-call', name: 'bash' }] } } },
    { type: 'assistant/message', seq: 16, data: { turn: 2, message: { content: [{ type: 'text', text: 'final answer' }] } } },
    { type: 'assistant/message', seq: 17, data: { turn: 2, message: { content: [{ type: 'tool-call', name: 'todo_write' }] } } },
    { type: 'turn/end', seq: 18, data: { turn: 2 } },
  ]
  assert.equal(lastAssistantTextForTurn(events, 2, 9), 'final answer')
  assert.equal(lastAssistantTextForTurn(events, 1, 9), 'old turn')
  assert.equal(lastAssistantTextForTurn(events, 3, 9), '')
  assert.equal(lastAssistantTextForTurn(events, null, 9), '')
})

test('task notifications carry task identity, state, and bounded result', () => {
  const record = {
    ...task('pbt-123'),
    state: 'completed',
    instruction: 'Fix the failing tests',
    resultText: 'All tests pass',
    resultEmpty: false,
    failureReason: null,
  }
  const text = formatTaskNotification(record, { maxResultChars: 4000 })
  assert.ok(text.includes('pbt-123'))
  assert.ok(text.includes('target-1'))
  assert.ok(text.includes('completed'))
  assert.ok(text.includes('Fix the failing tests'))
  assert.ok(text.includes('All tests pass'))
  const failed = formatTaskNotification({ ...record, state: 'failed', resultText: '', failureReason: 'error:RATE' }, { maxResultChars: 4000 })
  assert.ok(failed.includes('failure: error:RATE'))
  const long = formatTaskNotification({ ...record, resultText: 'x'.repeat(100) }, { maxResultChars: 10 })
  assert.ok(long.includes('[truncated]'))
})
