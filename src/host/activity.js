// This is an owner-only projection. Never send event bodies, stdout, command
// arguments, URL query strings or tool results across the panel API.
const WINDOW = 1500
const LIMIT = 30
const short = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 320) : ''

function recordTool(groups, call, at) {
  const { name } = call
  function add(group, value) {
    const label = short(value)
    if (label) groups[group].set(label, { label, at, tool: name })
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
          const file = line.match(/^\*\*\* (?:Add File|Update File): (.+)$/)
          if (file) add('outputs', lines[i + 1]?.match(/^\*\*\* Move to: (.+)$/)?.[1] || file[1])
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
  const command = /^(?:node|npm|pnpm|yarn|cargo|python3?|git|go|make|bash|pwsh|curl|wget|cd|rg|grep|cat|ls|find|sleep|ffmpeg|uv|bun|deno|docker)$/.test(program)
  const known = /^(?:run|test|build|status|install|dev|start|diff|check|log|lint|fetch|serve)$/.test(verb)
  const label = command ? program + (known ? ' ' + verb : '') : short(kind)
  return { id: data.jobId ?? data.id, label, status: status ?? 'unknown', at: finishedAt ?? startedAt }
}

export function projectEvents(events, owner, agentLimit = LIMIT) {
  const groups = { agents: new Map(), jobs: new Map(), skills: new Map(), outputs: new Map(), web: new Map(), sources: new Map() }
  const calls = new Map()
  for (const { type, data, time } of events.slice(-WINDOW)) {
    if (!data) continue
    if (type === 'subagent/catalog' && data.childId && data.childId !== owner) {
      groups.agents.set(data.childId, {
        id: data.childId, label: short(data.label), name: short(data.name),
        external: data.mode === 'external', at: data.childCreatedAt,
      })
    } else if ((type === 'job/registered' || type === 'job/settled') && data.owner === owner && data.jobId) {
      groups.jobs.set(data.jobId, jobRow(data))
    } else if (type === 'tool/call' && data.callId) {
      calls.set(data.callId, data)
    } else if (type === 'tool/result') {
      const id = data.message?.toolCallId
      const call = calls.get(id)
      calls.delete(id)
      if (call && !data.error && !data.message.isError) recordTool(groups, call, time)
    }
  }
  return Object.fromEntries(Object.entries(groups).map(([key, items]) =>
    [key, [...items.values()].sort((a, b) => b.at - a.at).slice(0, key === 'agents' ? agentLimit : LIMIT)]))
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
    const data = await pending.read
    const jobs = new Map(data.jobs.map(row => [row.id, row]))
    try {
      for (const job of ctx.get?.('jobs')?.list(owner) ?? []) {
        if (job.owner === owner) jobs.set(job.id, jobRow(job))
      }
    } catch { /* An unavailable job registry need not hide recorded work. */ }
    const agents = data.agents.map(row => {
      const status = !row.external && ctx.agents?.get(row.id)?.status
      return { ...row, status: status || 'unknown' }
    })
    const running = row => Number(['running', 'stopping'].includes(row.status))
    const visible = rows => rows.sort((a, b) => running(b) - running(a) || b.at - a.at).slice(0, LIMIT)
    return { ...data, agents: visible(agents), jobs: visible([...jobs.values()]) }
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
      const data = projectEvents(events, owner, WINDOW)
      if (this.pending === pending) this.cache = { session: new WeakRef(session), owner, seq, data }
      return data
    }
    const snapshot = await ctx.sessionQuery.readSession(owner)
    const start = Math.max(snapshot.inheritedEventCount ?? 0, snapshot.events.length - WINDOW)
    return projectEvents(snapshot.events.slice(start), owner, WINDOW)
  }
}
