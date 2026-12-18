/**
 * Task state machine helpers. All functions are pure: the Host service owns
 * persistence and side effects, this module owns ordering, admission, and
 * transition rules.
 */
import {
  ACTIVE_TASK_SET,
  IN_FLIGHT_TASK_SET,
  SCHEMA_VERSION,
  TERMINAL_TASK_SET,
} from './constants.js'

export function isTerminalState(state) {
  return TERMINAL_TASK_SET.has(state)
}

export function isActiveState(state) {
  return ACTIVE_TASK_SET.has(state)
}

export function isInFlightState(state) {
  return IN_FLIGHT_TASK_SET.has(state)
}

/**
 * Build a fresh queued task.
 * @param {{taskId: string, botSessionId: string, targetSessionId: string, instruction: string, now: number}} input
 */
export function newTaskRecord({ taskId, botSessionId, targetSessionId, instruction, now, sequence = 0 }) {
  return {
    schemaVersion: SCHEMA_VERSION,
    taskId,
    sequence,
    botSessionId,
    targetSessionId,
    instruction,
    state: 'queued',
    messageId: null,
    baselineSeq: null,
    turn: null,
    turnStartSeq: null,
    resultText: null,
    resultEmpty: null,
    resultTruncated: null,
    failureReason: null,
    turnEndKind: null,
    notificationStatus: 'none',
    notificationMessageId: null,
    notificationError: null,
    notificationAttemptedAt: null,
    timeline: [{ state: 'queued', at: now }],
    createdAt: now,
    updatedAt: now,
    dispatchingAt: null,
    deliveredAt: null,
    runningAt: null,
    terminalAt: null,
  }
}

/**
 * Produce the next immutable task record for a state change.
 * @param {object} task current record
 * @param {string} nextState
 * @param {{at: number, patch?: object}} options
 */
export function transitionTask(task, nextState, { at, patch = {} }) {
  const next = { ...task, ...patch, state: nextState, updatedAt: at }
  const timeline = Array.isArray(task.timeline) ? [...task.timeline] : []
  if (task.state !== nextState) timeline.push({ state: nextState, at })
  next.timeline = timeline
  if (isTerminalState(nextState)) next.terminalAt = at
  return next
}

/** Queue order: persisted monotonic sequence, then creation time and id. */
export function compareTaskOrder(a, b) {
  return (a.sequence ?? 0) - (b.sequence ?? 0) || a.createdAt - b.createdAt || a.taskId.localeCompare(b.taskId)
}

/** All tasks for one target, in creation order. */
export function tasksForTarget(tasks, targetSessionId) {
  return tasks
    .filter(task => task.targetSessionId === targetSessionId)
    .sort(compareTaskOrder)
}

/** The in-flight task (dispatching/delivered/running) for a target, if any. */
export function activeTaskForTarget(tasks, targetSessionId) {
  return tasks.find(task => task.targetSessionId === targetSessionId && isInFlightState(task.state)) ?? null
}

/** Tasks waiting for dispatch, FIFO. */
export function queuedTasksForTarget(tasks, targetSessionId) {
  return tasksForTarget(tasks, targetSessionId).filter(task => task.state === 'queued')
}

/** Head of the target's queue. */
export function nextQueuedTask(tasks, targetSessionId) {
  return queuedTasksForTarget(tasks, targetSessionId)[0] ?? null
}

/** Count of tasks currently in flight (dispatching/delivered/running). */
export function countInFlightTasks(tasks) {
  return tasks.reduce((count, task) => count + (isInFlightState(task.state) ? 1 : 0), 0)
}

/** Count of queued tasks for a target. */
export function countQueuedForTarget(tasks, targetSessionId) {
  return queuedTasksForTarget(tasks, targetSessionId).length
}

/** Count of this Bot's sends within the last hour. */
export function countSendsInLastHour(tasks, botSessionId, now) {
  const cutoff = now - 3_600_000
  return tasks.filter(task => task.botSessionId === botSessionId && task.createdAt > cutoff).length
}

/**
 * Admission checks for a new send. Returns an error code or null.
 * @param {{tasks: object[], botSessionId: string, targetSessionId: string, limits: {maxQueuedPerTarget: number, maxSendsPerHour: number}, now: number}} input
 */
export function sendAdmissionError({ tasks, botSessionId, targetSessionId, limits, now }) {
  if (countSendsInLastHour(tasks, botSessionId, now) >= limits.maxSendsPerHour) {
    return 'PERSONAL_BOT_LIMIT_EXCEEDED'
  }
  if (countQueuedForTarget(tasks, targetSessionId) >= limits.maxQueuedPerTarget) {
    return 'PERSONAL_BOT_QUEUE_FULL'
  }
  return null
}

/**
 * Whether a queued task may become the target's in-flight task.
 * @param {{tasks: object[], targetSessionId: string, limits: {maxActiveTasks: number}, now: number}} input
 */
export function canStartQueuedTask({ tasks, targetSessionId, limits }) {
  if (activeTaskForTarget(tasks, targetSessionId)) return false
  if (!nextQueuedTask(tasks, targetSessionId)) return false
  if (countInFlightTasks(tasks) >= limits.maxActiveTasks) return false
  return true
}

/**
 * Drop expired terminal tasks while keeping every active task and the most
 * recent terminal history.
 * @param {object[]} tasks
 * @param {{now: number, retentionDays: number, maxTerminal?: number}} options
 * @returns {{keep: object[], remove: object[]}}
 */
export function pruneTaskRecords(tasks, { now, retentionDays, maxTerminal = 2000 }) {
  const retentionMs = Math.max(1, retentionDays) * 86_400_000
  const active = []
  const terminal = []
  const expired = []
  const protectedTerminal = []
  for (const task of tasks) {
    if (!isTerminalState(task.state)) {
      active.push(task)
      continue
    }
    // A terminal task whose one-shot notification has not been delivered yet
    // stays visible so a later startup or reconnect can still wake the Bot.
    if (task.notificationStatus === 'pending' || task.notificationStatus === 'sending') {
      protectedTerminal.push(task)
      continue
    }
    const at = typeof task.terminalAt === 'number' ? task.terminalAt : task.updatedAt
    if (now - at <= retentionMs) terminal.push(task)
    else expired.push(task)
  }
  terminal.sort((a, b) => (a.terminalAt ?? a.updatedAt) - (b.terminalAt ?? b.updatedAt))
  const overflow = Math.max(0, terminal.length - Math.max(0, maxTerminal))
  const dropped = terminal.slice(0, overflow)
  const keepTerminal = terminal.slice(overflow)
  return { keep: [...active, ...protectedTerminal, ...keepTerminal], remove: [...expired, ...dropped] }
}

/**
 * Whether a target turn end reason means the turn completed normally.
 * @param {{kind?: string}|null|undefined} reason
 */
export function turnEndSucceeded(reason) {
  return reason?.kind === 'completed' || reason?.kind === 'max-tokens'
}

/**
 * Stable description of a turn end reason for task history.
 * @param {{kind?: string, reason?: {kind?: string}, error?: {code?: string}}|null|undefined} reason
 */
export function describeTurnEnd(reason) {
  if (!reason || typeof reason !== 'object') return 'unknown'
  const kind = typeof reason.kind === 'string' ? reason.kind : 'unknown'
  if (kind === 'aborted') {
    const cause = typeof reason.reason?.kind === 'string' ? reason.reason.kind : 'unknown'
    return `aborted:${cause}`
  }
  if (kind === 'error') {
    const code = typeof reason.error?.code === 'string' ? reason.error.code : 'UNKNOWN'
    return `error:${code}`
  }
  return kind
}

/** DSH appends claimed inbox messages *inside* the turn. A sequence number
 * alone is not attribution: a user may start another turn during delivery. */
export function claimedTurn(events, task) {
  if (!task.messageId || !Number.isInteger(task.baselineSeq)) return null
  let open = null
  for (const event of events) {
    // Session.seq is the next available offset, not the last published event.
    if (event.seq < task.baselineSeq) continue
    if (event.type === 'turn/start') open = event
    if (event.type === 'turn/end') open = null
    if (!open || event.type !== 'user/message' || event.data?.id !== task.messageId) continue
    if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') continue
    const source = event.data.source
    // Older logs can omit the source. An explicit conflicting origin is never a match.
    if (source && source.kind !== 'agent-message') continue
    if (source && task.senderSessionId && source.senderSessionId !== task.senderSessionId) continue
    return open
  }
  return null
}
