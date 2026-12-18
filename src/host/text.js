/**
 * Pure text helpers for reading Session logs and rendering task results.
 * Only visible user/assistant conversation text crosses this boundary;
 * system, tool, and raw event JSON never do.
 */
import { MATCH_EXCERPT_CHARS, PER_MESSAGE_CHARS } from './constants.js'

/**
 * @param {string} text
 * @param {number} maxChars
 * @returns {{text: string, truncated: boolean}}
 */
export function truncateText(text, maxChars) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0
  if (value.length <= limit) return { text: value, truncated: false }
  let end = limit
  // Do not split a surrogate pair at the cut.
  if (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
  }
  return { text: value.slice(0, end), truncated: true }
}

/**
 * Extract visible text blocks from a content array (or a plain string).
 * @param {unknown} content
 * @returns {string}
 */
export function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

// DSH stores runtime reminders, skill catalogs and plugin notices as
// user/message, and replacement copies are for the model only. Older logs
// can omit both the source and placement, or wrap the user message in data.
function conversationText(event) {
  if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return ''
  const human = event.type === 'user/message'
  const message = event.data?.message ?? (human ? event.data : undefined)
  if (!message || (message.role !== undefined && message.role !== (human ? 'user' : 'assistant'))) return ''
  const source = message.source === undefined ? event.data.source : message.source
  if (source !== undefined && source?.kind !== (human ? 'user' : 'model')) return ''
  return extractTextFromContent(message.content)
}

/**
 * Project Session events onto ordered visible conversation messages.
 * @param {Array<{type: string, seq: number, time?: number, data?: any}>} events
 * @returns {Array<{index: number, seq: number, role: 'user'|'assistant', text: string, time: number|null}>}
 */
export function visibleMessagesFromEvents(events) {
  const messages = []
  let index = 0
  for (const event of events ?? []) {
    if (!event || (event.type !== 'user/message' && event.type !== 'assistant/message')) continue
    const text = conversationText(event)
    if (!text) continue
    index += 1
    messages.push({
      index,
      seq: event.seq,
      role: event.type === 'user/message' ? 'user' : 'assistant',
      text,
      time: typeof event.time === 'number' ? event.time : null,
    })
  }
  return messages
}

/**
 * Build the bounded result of `personal_bot_read`.
 * @param {object} input
 * @param {string} input.sessionId
 * @param {string|null} input.title
 * @param {unknown[]} input.events
 * @param {string|undefined} input.query
 * @param {number} input.tail
 * @param {number} input.limit
 * @param {number} input.maxReadChars
 * @returns {object}
 */
export function buildReadResult({
  sessionId,
  title,
  events,
  query,
  tail,
  limit,
  maxReadChars,
}) {
  const messages = visibleMessagesFromEvents(events)
  const budget = Math.max(0, maxReadChars | 0)
  if (typeof query === 'string' && query.trim().length > 0) {
    const needle = query.trim().toLowerCase()
    const matching = messages.filter(message => message.text.toLowerCase().includes(needle))
    const matchCount = matching.length
    const selected = matching.slice(-Math.max(1, limit))
    let remaining = budget
    let truncated = matchCount > selected.length
    const matches = []
    for (const message of selected) {
      if (remaining <= 0) {
        truncated = true
        break
      }
      const haystack = message.text.toLowerCase()
      const at = Math.max(0, haystack.indexOf(needle))
      const windowSize = Math.min(MATCH_EXCERPT_CHARS, remaining)
      let start = Math.max(0, at - Math.floor(windowSize / 3))
      let end = Math.min(message.text.length, start + windowSize)
      if (end - start < windowSize) start = Math.max(0, end - windowSize)
      let excerpt = message.text.slice(start, end)
      let excerptTruncated = start > 0 || end < message.text.length
      if (excerpt.length > remaining) {
        excerpt = excerpt.slice(0, remaining)
        excerptTruncated = true
      }
      if (excerptTruncated) truncated = true
      remaining -= excerpt.length
      matches.push({
        index: message.index,
        seq: message.seq,
        role: message.role,
        time: message.time,
        excerpt,
        truncated: excerptTruncated,
      })
    }
    return {
      sessionId,
      title: title ?? null,
      query,
      matches,
      matchCount,
      returned: matches.length,
      totalMessages: messages.length,
      truncated,
    }
  }

  const selected = messages.slice(-Math.max(1, tail))
  let remaining = budget
  let truncated = messages.length > selected.length
  const out = []
  for (let i = selected.length - 1; i >= 0; i -= 1) {
    if (remaining <= 0) {
      truncated = true
      break
    }
    const message = selected[i]
    const allowed = Math.min(PER_MESSAGE_CHARS, remaining)
    const cut = message.text.length > allowed
    const text = cut ? message.text.slice(0, allowed) : message.text
    if (cut) truncated = true
    remaining -= text.length
    out.unshift({
      index: message.index,
      seq: message.seq,
      role: message.role,
      time: message.time,
      text,
      truncated: cut,
    })
  }
  return {
    sessionId,
    title: title ?? null,
    messages: out,
    totalMessages: messages.length,
    returned: out.length,
    truncated,
  }
}

/**
 * Last non-empty assistant text within one target turn, read from the
 * durable log after `turn/end`.
 * @param {Array<{type: string, seq: number, data?: any}>} events
 * @param {number|null|undefined} turn
 * @param {number|null|undefined} baselineSeq
 * @returns {string}
 */
export function lastAssistantTextForTurn(events, turn, baselineSeq) {
  if (typeof turn !== 'number') return ''
  const list = events ?? []
  const start = list.find(event => event?.type === 'turn/start'
    && event.data?.turn === turn
    && (typeof baselineSeq !== 'number' || event.seq >= baselineSeq))
  const minSeq = start !== undefined
    ? start.seq
    : (typeof baselineSeq === 'number' ? baselineSeq : -1)
  let last = ''
  for (const event of list) {
    if (!event || event.seq <= minSeq) continue
    if (start && (event.type === 'turn/start' || event.type === 'turn/end')) break
    if (event.type !== 'assistant/message' || event.data?.turn !== turn) continue
    const text = conversationText(event)
    if (text) last = text
  }
  return last
}

/**
 * Render the one-shot internal notification delivered to the Bot Session as
 * an `agent-message` from the target Session.
 * @param {object} task
 * @param {{maxResultChars: number, maxInstructionChars?: number}} options
 * @returns {string}
 */
export function formatTaskNotification(task, { maxResultChars, maxInstructionChars = 1000 }) {
  const lines = [
    'DSH Xixi Bot task notification',
    `taskId: ${task.taskId}`,
    `targetSessionId: ${task.targetSessionId}`,
    `state: ${task.state}`,
  ]
  const instruction = truncateText(task.instruction ?? '', maxInstructionChars)
  lines.push(`instruction: ${instruction.text}${instruction.truncated ? ' [truncated]' : ''}`)
  if (task.failureReason) lines.push(`failure: ${task.failureReason}`)
  if (task.state === 'completed' || task.state === 'failed' || task.state === 'unknown') {
    const result = truncateText(task.resultText ?? '', Math.max(0, maxResultChars))
    if (task.state === 'completed') {
      lines.push(result.text.length > 0
        ? `result: ${result.text}${result.truncated ? ' [truncated]' : ''}`
        : 'result: (no assistant text was recorded in the final turn)')
      if (task.resultEmpty === true) lines.push('resultEmpty: true')
    } else if (result.text.length > 0) {
      lines.push(`lastAssistantText: ${result.text}${result.truncated ? ' [truncated]' : ''}`)
    }
    if (task.state === 'unknown') {
      lines.push('note: delivery or completion could not be confirmed; the task will not be resent automatically.')
    }
  }
  lines.push(`Use personal_bot_task_get with task_id "${task.taskId}" for the full record.`)
  return lines.join('\n')
}
