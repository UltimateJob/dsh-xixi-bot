/**
 * Skydive-lite: the interaction model of a continuous desktop session, built in.
 *
 * The reference is OpenAI's Skydive technical brief: the model keeps watching
 * while it acts, every action is checked again before it runs, a user who
 * changes their mind interrupts the queue, and every step is timed. This
 * module owns that model and nothing else. It does not touch the screen: the
 * hands and eyes are the session's computer-use tool, and every action here
 * is a decision about whether that tool may run it.
 *
 * One session holds:
 * - a timeline of observations, decisions, results, and interrupts;
 * - a revision that an interrupt bumps, so queued actions of the old
 *   instruction are dropped instead of executed;
 * - the latest observation (app, window, summary, optional frame geometry);
 * - per-action claims, so a repeated action id never runs twice;
 * - timings from commit to result.
 */
import { randomUUID } from 'node:crypto'

export const DESKTOP_ACTION_TYPES = Object.freeze(['click', 'double_click', 'type', 'key', 'scroll', 'drag', 'wait'])

/** Apps no action may target: credentials and system settings. */
const DENIED_APPS = Object.freeze([/keychain/i, /钥匙串/, /1password/i, /bitwarden/i, /system settings/i, /系统设置/])
/** Apps where pressing Enter sends something to other people. */
const OUTBOUND_APPS = Object.freeze([/mail/i, /邮件/, /wechat/i, /微信/, /feishu/i, /飞书/, /slack/i, /messages/i, /信息/])

const text = (value) => (typeof value === 'string' ? value.trim() : '')
const matches = (patterns, value) => patterns.some((pattern) => pattern.test(value))

/**
 * Map a point in the image the model saw to desktop coordinates: normalize
 * by the image size, scale by the captured area, add the area's origin.
 * @param {{x: number, y: number}} point
 * @param {{imageWidth: number, imageHeight: number, originX?: number, originY?: number, width: number, height: number}} area
 * @returns {{x: number, y: number}|null}
 */
export function mapImagePoint(point, area) {
  const imageWidth = Number(area?.imageWidth)
  const imageHeight = Number(area?.imageHeight)
  const width = Number(area?.width)
  const height = Number(area?.height)
  const x = Number(point?.x)
  const y = Number(point?.y)
  if (![imageWidth, imageHeight, width, height, x, y].every(Number.isFinite)) return null
  if (imageWidth <= 0 || imageHeight <= 0 || width <= 0 || height <= 0 || x < 0 || y < 0 || x >= imageWidth || y >= imageHeight) return null
  return {
    x: Math.round((Number(area.originX) || 0) + (x / imageWidth) * width),
    y: Math.round((Number(area.originY) || 0) + (y / imageHeight) * height),
  }
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return null
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
}

/**
 * @param {object} [options]
 * @param {() => number} [options.now]
 * @param {() => string} [options.id]
 */
export function createDesktopSession({ now = () => Date.now(), id = () => randomUUID() } = {}) {
  let revision = 1
  let paused = false
  /** @type {null|{id: string, at: number, app: string, window: string, summary: string, area: object|null}} */
  let frame = null
  let timeline = []
  const claimed = new Set()
  const approved = new Set()
  const calls = new Map()
  const counts = { observed: 0, committed: 0, executed: 0, dropped: 0, replanned: 0, blocked: 0, asked: 0, duplicates: 0, interrupts: 0, results: 0 }
  const latencies = []

  function record(kind, data) {
    timeline.push({ at: now(), kind, revision, ...data })
    if (timeline.length > 200) timeline = timeline.slice(-200)
  }

  function observe(input) {
    approved.clear()
    const previous = frame
    frame = {
      id: id(),
      at: now(),
      app: text(input?.app),
      window: text(input?.window),
      summary: text(input?.summary),
      area: input?.area && typeof input.area === 'object' ? input.area : null,
    }
    counts.observed += 1
    record('observe', { frameId: frame.id, app: frame.app, window: frame.window })
    const windowChanged = Boolean(previous) && (previous.app !== frame.app || previous.window !== frame.window)
    return { frame, revision, paused, windowChanged }
  }

  function interrupt(reason) {
    approved.clear()
    frame = null
    paused = true
    revision += 1
    for (const call of calls.values()) if (!call.done) call.superseded = true
    counts.interrupts += 1
    record('interrupt', { reason: text(reason) })
    return { revision, paused, pendingDropped: [...calls.values()].filter((call) => call.superseded && !call.done).length }
  }

  function resume() {
    // The owner may have moved the screen even after a paused observation.
    if (paused) frame = null
    paused = false
    record('resume', {})
    return { revision, paused }
  }

  function approve(actionId) {
    const key = text(actionId)
    if (key) approved.add(key)
    record('approve', { actionId: key })
    return { approved: key }
  }

  function decide(action) {
    const actionId = text(action?.id) || id()
    const type = text(action?.type)
    const base = { id: actionId, type }
    if (paused || (action?.revision !== undefined && Number(action.revision) !== revision)) {
      counts.dropped += 1
      return { ...base, decision: 'DROP', reason: paused ? 'paused by an interrupt' : 'stale revision' }
    }
    if (!frame || text(action?.frameId) !== frame.id) {
      counts.replanned += 1
      return { ...base, decision: 'REPLAN', reason: 'the screen moved on; observe again' }
    }
    if (!DESKTOP_ACTION_TYPES.includes(type) || matches(DENIED_APPS, `${frame.app} ${frame.window} ${text(action?.target)}`)) {
      counts.blocked += 1
      return { ...base, decision: 'BLOCK', reason: 'not permitted here' }
    }
    const outbound = type === 'key' && /^(enter|return)$/i.test(text(action?.key)) && matches(OUTBOUND_APPS, `${frame.app} ${frame.window}`)
    if ((action?.sensitive === true || outbound) && !approved.has(actionId)) {
      counts.asked += 1
      return { ...base, decision: 'ASK_USER', reason: outbound ? 'Enter sends to other people here' : 'marked sensitive' }
    }
    if (claimed.has(actionId)) {
      counts.duplicates += 1
      return { ...base, decision: 'DUPLICATE', reason: 'already dispatched' }
    }
    const mapped = type === 'click' || type === 'double_click' || type === 'drag'
      ? mapImagePoint({ x: action?.x, y: action?.y }, frame.area)
      : null
    if ((type === 'click' || type === 'double_click' || type === 'drag') && !mapped) {
      counts.blocked += 1
      return { ...base, decision: 'BLOCK', reason: 'no usable point or frame geometry' }
    }
    claimed.add(actionId)
    approved.delete(actionId)
    counts.executed += 1
    return { ...base, decision: 'EXECUTE', mapped }
  }

  function commit(input) {
    const callId = text(input?.callId) || id()
    if (calls.has(callId)) throw new Error('Desktop round already submitted')
    const actions = Array.isArray(input?.actions) ? input.actions.slice(0, 20) : []
    counts.committed += 1
    const decisions = actions.map((action) => decide({ frameId: input?.frameId, ...action }))
    if (calls.size >= 1000) calls.delete(calls.keys().next().value)
    calls.set(callId, { at: now(), done: false, superseded: false, ids: decisions.filter((entry) => entry.decision === 'EXECUTE').map((entry) => entry.id) })
    record('commit', { callId, decisions: decisions.map((entry) => `${entry.id}:${entry.decision}`) })
    return { callId, revision, paused, frameId: frame?.id ?? null, decisions }
  }

  function release(callId, frameId, action) {
    const call = calls.get(callId)
    if (!call || call.done || call.superseded) throw new Error('Desktop round expired')
    const decision = decide({ ...action, frameId })
    if (decision.decision === 'EXECUTE') call.ids.push(decision.id)
    return decision
  }

  function result(input) {
    const callId = text(input?.callId)
    const call = calls.get(callId)
    const ok = input?.ok === true
    const confirmed = call && !call.done && !call.superseded && call.ids.length > 0
    counts.results += 1
    let latency = null
    if (call && !call.done) {
      latency = Math.max(0, now() - call.at)
      if (latencies.length >= 1000) latencies.shift()
      latencies.push(latency)
      call.done = true
    }
    record('result', { callId, ok, summary: text(input?.summary).slice(0, 300), superseded: call?.superseded === true })
    return {
      callId,
      ok,
      latencyMs: latency,
      // An action whose result is unknown after an interrupt is never retried blindly.
      status: !confirmed ? 'result-unconfirmed' : ok ? 'verified' : 'failed',
    }
  }

  function report() {
    const sorted = [...latencies].sort((left, right) => left - right)
    return {
      revision,
      paused,
      frameId: frame?.id ?? null,
      counts: { ...counts },
      latencyMs: { samples: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95) },
      timeline: timeline.slice(-20),
    }
  }

  function reset() {
    revision = 1
    paused = false
    frame = null
    timeline = []
    claimed.clear()
    approved.clear()
    calls.clear()
    for (const key of Object.keys(counts)) counts[key] = 0
    latencies.length = 0
    return { revision, paused }
  }

  return { observe, interrupt, resume, approve, commit, release, result, report, reset }
}

/** One tool call into the session. */
export function desktopCall(session, input) {
  const operation = text(input?.operation)
  switch (operation) {
    case 'observe': return session.observe(input)
    case 'commit': return session.commit(input)
    case 'result': return session.result(input)
    case 'interrupt': return session.interrupt(input.reason)
    case 'resume': return session.resume()
    case 'approve': return session.approve(input.action_id)
    case 'report': return session.report()
    case 'reset': return session.reset()
    default: throw new Error(`unknown operation "${operation}"`)
  }
}
