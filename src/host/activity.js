import { isAbsolute, resolve } from 'node:path'
import { safeInput } from './memory-model.js'

// This is an owner-only projection. Never send raw events, stdout, command
// arguments, URL query strings or tool results across the panel API.
const WINDOW = 1500
const LIMIT = 30
// Only retain categories and timestamps. A shell result is evidence of a
// response, not proof that a test passed or a process finished.
const steps = new Map([
  ['bash', 'command'], ['pwsh', 'command'], ['read', 'read'], ['read_image', 'read'],
  ['glob', 'search'], ['grep', 'search'], ['apply_patch', 'write'], ['write', 'write'],
  ['edit', 'write'], ['personal_bot_create_workspace', 'workspace'], ['subagent', 'delegate'],
  ['job_output', 'job'], ['job_list', 'job'], ['personal_bot_agenda', 'agenda'],
])

function recordStep(trace, kind, time, failed = false) {
  if (!trace || !kind || !Number.isFinite(time) || time < trace.start) return
  trace.recent.unshift({ kind, at: time, failed })
  if (trace.recent.length > 5) trace.recent.pop()
}
const short = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 320) : ''

// A checklist snapshot replaces the entire previous one, even on clear.
// Count the whole list, but keep a bounded slice around the current step.
function checklist(todos, time, currentTurn) {
  if (!Array.isArray(todos) || !todos.length) return null
  let completed = 0
  let first = -1
  let active = -1
  for (const [i, task] of todos.entries()) {
    if (!['pending', 'completed', 'in_progress'].includes(task?.status)) return null
    if (task.status === 'completed') completed++
    else if (first < 0) first = i
    if (active < 0 && task.status === 'in_progress') active = i
  }
  const total = todos.length
  const focus = active >= 0 ? active : first >= 0 ? first : total - 1
  const offset = Math.max(0, Math.min(focus - 1, total - LIMIT))
  const items = todos.slice(offset, offset + LIMIT).map(({ content, status }) => ({
    status, text: typeof content === 'string' && content.length <= 320 && safeInput(content) ? short(content) : null,
  }))
  return { completed, total, offset, items, at: Number.isFinite(time) ? time : null, currentTurn }
}

function recordTool(groups, call, at, key) {
  const { name } = call
  function add(group, value) {
    const label = short(value)
    if (label) groups[group].set(group === 'outputs' ? key(label) : label, { label, at, tool: name })
  }
  if (['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'].includes(name)) return add('skills', name)
  if (/^mcp__[-.\w]{1,120}$/.test(name)) return add('skills', name)
  if (!['write', 'edit', 'apply_patch', 'read', 'read_image', 'web_fetch', 'skill'].includes(name)) return
  if (typeof call.arguments !== 'string' || call.arguments.length > 2_000_000) return
  try {
    const args = JSON.parse(call.arguments)
    switch (name) {
      case 'web_fetch': {
        const url = new URL(args.url)
        if (['http:', 'https:'].includes(url.protocol)) add('web', url.origin)
        break
      }
      case 'skill': add('skills', args.name); break
      case 'read': case 'read_image': add('sources', args.file_path); break
      case 'apply_patch': {
        if (typeof args.input !== 'string') break
        const lines = args.input.split('\n')
        for (const [i, line] of lines.entries()) {
          const file = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/)
          if (!file) continue
          const moved = lines[i + 1]?.match(/^\*\*\* Move to: (.+)$/)?.[1]
          if (moved || file[1] === 'Delete') groups.outputs.delete(key(short(file[2])))
          if (file[1] !== 'Delete') add('outputs', moved || file[2])
        }
        break
      }
      default: add('outputs', args.file_path)
    }
  } catch { /* Malformed and legacy calls don't contribute sidebar rows. */ }
}

function jobRow(data) {
  const { status, kind, startedAt, finishedAt } = data
  // Even benign commands may contain credentials. Limit previews to known
  // executables and a few non-sensitive subcommands.
  const [program, verb] = short(data.label).split(/\s+/)
  const command = /^(?:node|npm|pnpm|yarn|cargo|python3?|git|go|make|bash|pwsh|curl|wget|cd|rg|grep|cat|ls|find|sleep|shasum|sha256sum|ffmpeg|uv|bun|deno|docker)$/.test(program)
  const known = /^(?:run|test|build|status|install|dev|start|diff|check|log|lint|fetch|serve)$/.test(verb)
  const label = command ? program + (known ? ' ' + verb : '') : short(kind)
  return { id: data.jobId ?? data.id, label, status: status ?? 'unknown', at: finishedAt ?? startedAt }
}

function foregroundBash(call) {
  if (call?.name !== 'bash' || typeof call.arguments !== 'string' || call.arguments.length > 2_000_000) return false
  try {
    const args = JSON.parse(call.arguments)
    return typeof args?.command === 'string' && (args.run_in_background === undefined || args.run_in_background === false)
  } catch { return false }
}

export function projectEvents(events, owner, agentLimit = LIMIT, cwd) {
  return projectActivity(events, owner, agentLimit, cwd).data
}

function projectActivity(events, owner, agentLimit, cwd) {
  const groups = { agents: new Map(), jobs: new Map(), skills: new Map(), outputs: new Map(), web: new Map(), sources: new Map() }
  const calls = new Map()
  const foreground = new Set()
  const blocking = new Map()
  let children = new Set()
  const key = name => typeof cwd === 'string' && isAbsolute(cwd) ? resolve(cwd, name) : name
  let latest, resumeFrom, trace
  for (const { type, data, time, seq } of events.slice(-WINDOW)) {
    if (type === 'turn/start') {
      children = new Set()
      resumeFrom = undefined
      trace = Number.isFinite(time) ? { start: time, recent: [] } : undefined
    }
    if (type === 'turn/end' && trace) {
      if (Number.isFinite(time) && time >= trace.start) trace.end = time
      trace = undefined
    }
    if (type === 'deliverables/presented' || type === 'user/message' && data?.source?.kind === 'user') resumeFrom = undefined
    if (latest && (type === 'turn/start' || type === 'turn/end')) latest.currentTurn = false
    if (type === 'todo/write') {
      latest = { todos: data?.todos, time, currentTurn: true, children, trace }
      resumeFrom = Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined
      continue
    }
    if (!data) continue
    if (type === 'deliverables/presented' && Array.isArray(data.files)) {
      if (data.files.length) recordStep(trace, 'delivered', time)
      for (const [index, file] of data.files.entries()) {
        const label = short(file?.path)
        if (label && label === file.path && isAbsolute(label)) {
          const delivery = Number.isSafeInteger(seq) && seq >= 0 ? { sessionId: owner, seq, index } : undefined
          groups.outputs.set(key(label), { label, at: time, tool: 'present', ...(delivery && { delivery }) })
        }
      }
    } else if (type === 'subagent/catalog' && data.childId && data.childId !== owner) {
      children.add(data.childId)
      groups.agents.set(data.childId, {
        id: data.childId, label: short(data.label), name: short(data.name),
        external: data.mode === 'external', at: data.childCreatedAt,
      })
    } else if (type === 'user/message' && data.source?.kind === 'subagent-settled') {
      const child = groups.agents.get(data.source.senderSessionId)
      if (child && !child.external && data.source.stopReason === 'completed') child.status = 'completed'
    } else if ((type === 'job/registered' || type === 'job/settled') && data.owner === owner && data.jobId) {
      // DSH creates jobs even for blocking shell calls. Suppress only jobs
      // tied to a known foreground call, including their live registry rows.
      const callId = data.toolCall?.callId
      if (data.kind === 'bash' && foregroundBash(calls.get(callId)?.call)) {
        foreground.add(data.jobId)
        if (type === 'job/registered') blocking.set(callId, jobRow(data))
      }
      if (type === 'job/settled') blocking.delete(callId)
      if (foreground.has(data.jobId)) continue
      groups.jobs.set(data.jobId, jobRow(data))
    } else if (type === 'tool/call' && data.callId) {
      calls.set(data.callId, { call: data, trace })
    } else if (type === 'tool/result') {
      const id = data.message?.toolCallId
      const entry = calls.get(id)
      const call = entry?.call
      calls.delete(id)
      if (call && entry.trace === trace) recordStep(trace, steps.get(call.name), time, Boolean(data.error || data.message?.isError))
      // A command can outlive its tool call (DSH promoteOnTimeout). Its
      // result precedes settlement, so restore the still-active job.
      const promoted = blocking.get(id)
      if (promoted) {
        blocking.delete(id)
        foreground.delete(promoted.id)
        groups.jobs.set(promoted.id, promoted)
      }
      if (call && !data.error && !data.message.isError) recordTool(groups, call, time, key)
    }
  }
  // Files read back for verification should have one home in the panel.
  // Resolve absolute and relative spellings against this session only.
  for (const label of groups.sources.keys()) {
    if (groups.outputs.has(key(label))) groups.sources.delete(label)
  }
  if (trace) {
    for (const entry of calls.values()) {
      if (entry.trace === trace && steps.get(entry.call.name) === 'command') trace.commandPending = true
    }
  }
  const rows = Object.fromEntries(Object.entries(groups).map(([key, items]) =>
    [key, [...items.values()].sort((a, b) => Number(b.tool === 'present') - Number(a.tool === 'present') || b.at - a.at)
      .slice(0, key === 'agents' ? agentLimit : LIMIT)]))
  return { data: { ...rows, progress: latest ? checklist(latest.todos, latest.time, latest.currentTurn) : null },
    foreground, checklistChildren: latest?.children, resumeFrom, trace: latest?.trace }
}

export class ActivityFeed {
  async read(ctx, owner) {
    if (!owner) return null
    const session = ctx.agents?.get(owner)?.session
    const seq = session?.seq
    // Polling and owner writes often overlap. Share just the event read,
    // never the live statuses or an owner response. A stalled read gets
    // another chance after 15s, without letting its late result win.
    const now = Date.now()
    let pending = this.pending
    if (!pending || pending.owner !== owner || pending.session !== session ||
        pending.seq !== seq || now - pending.started > 15000) {
      pending = { owner, session, seq, started: now }
      this.pending = pending
      pending.read = this.events(ctx, pending).finally(() => {
        if (this.pending === pending) this.pending = null
      })
    }
    const { data, foreground, checklistChildren, resumeFrom, trace } = await pending.read
    const jobs = new Map(data.jobs.map(row => [row.id, row]))
    try {
      for (const job of ctx.get?.('jobs')?.list(owner) ?? []) {
        if (job.owner === owner && !foreground.has(job.id)) jobs.set(job.id, jobRow(job))
      }
    } catch { /* An unavailable job registry need not hide recorded work. */ }
    const agents = data.agents.map(row => {
      const status = !row.external && ctx.agents?.get(row.id)?.status
      return { ...row, status: status || row.status || 'unknown' }
    })
    const running = row => Number(['running', 'stopping'].includes(row.status))
    const visible = rows => rows.sort((a, b) => running(b) - running(a) || b.at - a.at).slice(0, LIMIT)
    const live = ctx.agents?.get(owner)
    const progress = data.progress && {
      ...data.progress,
      collaborating: data.progress.completed < data.progress.total &&
        agents.some(row => row.status === 'running' && checklistChildren?.has(row.id)),
      running: data.progress.currentTurn && data.progress.items.some(item => item.status === 'in_progress') &&
        live?.status === 'running' && live.session === session && session?.seq === seq,
    }
    const result = { ...data, progress, agents: visible(agents), jobs: visible([...jobs.values()]) }
    if (progress && trace) {
      const active = progress.currentTurn && live?.status === 'running' && live.session === session && session?.seq === seq
      // Don't count downtime after an interrupted turn. Never mutate cached history.
      const until = active ? Date.now() : trace.end
      const last = Math.max(progress.at ?? trace.start, trace.recent[0]?.at ?? trace.start)
      progress.trace = { recent: trace.recent, active: Boolean(active),
        ...(active && until - last >= 120000 && { quietMinutes: Math.floor((until - last) / 60000) }),
        ...(active && trace.commandPending && { commandPending: true }),
        ...(until >= trace.start && { elapsed: Math.floor((until - trace.start) / 1000) }) }
    }
    if (progress && progress.completed < progress.total && !progress.collaborating &&
        !progress.running && resumeFrom !== undefined && (!live || (live.session === session && session?.seq === seq))) {
      result.resumeFrom = resumeFrom
    }
    return result
  }

  async events(ctx, pending) {
    const { owner, session, seq } = pending
    // Cache metadata only. Apply the child limit after looking up live status
    // so older, still-running children remain ahead of newer idle ones.
    if (session?.readEvents && Number.isSafeInteger(seq)) {
      if (this.cache?.session.deref() === session && this.cache.seq === seq && this.cache.owner === owner) {
        return this.cache.data
      }
      const events = await session.readEvents(Math.max(session.inheritedEventCount ?? 0, seq - WINDOW), seq)
      const data = projectActivity(events, owner, WINDOW, session.header?.cwd)
      if (this.pending === pending) this.cache = { session: new WeakRef(session), owner, seq, data }
      return data
    }
    const snapshot = await ctx.sessionQuery.readSession(owner)
    const start = Math.max(snapshot.inheritedEventCount ?? 0, snapshot.events.length - WINDOW)
    return projectActivity(snapshot.events.slice(start), owner, WINDOW, snapshot.header?.cwd)
  }
}
