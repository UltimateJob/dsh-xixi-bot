import { randomUUID } from 'node:crypto'
import { inboxEvidence } from './inbox.js'
import { advanceMemory, clearSummary, memoryFields } from './memory.js'
import { cloudSchema } from './cloud.js'
import { projectSchema } from './projects.js'
import { z } from 'zod'

const receipt = z.object({
  messageId: z.string(), due: z.number().int(), at: z.number().int(),
  status: z.enum(['unconfirmed', 'sent', 'failed', 'finished', 'interrupted', 'canceled']),
  previous: z.boolean().optional(),
})
const planSchema = z.object({
  id: z.string(), text: z.string().min(1).max(1000),
  repeat: z.enum(['once', 'daily', 'weekly']),
  due: z.number().int(), enabled: z.boolean(),
  last: z.enum(['draft', 'waiting', 'unconfirmed', 'sent', 'failed']),
  lastAt: z.number().int().optional(),
  revision: z.number().int().nonnegative().optional(),
  minute: z.number().int().min(0).max(1439).optional(),
  runs: z.array(receipt).max(10).optional(),
})

function minuteOfDay(due) {
  const date = new Date(due)
  return date.getHours() * 60 + date.getMinutes()
}

function schedule(input, now) {
  if (!z.iso.datetime({ offset: true }).safeParse(input.at).success) throw new Error('Expected an ISO timestamp with a time zone')
  const due = Date.parse(input.at)
  if (!Number.isFinite(due) || due <= now || due > now + 366 * 86400000) throw new Error('Choose a future time within a year')
  return { text: input.text.trim(), repeat: input.repeat ?? 'once', due, minute: minuteOfDay(due) }
}

export const personalSchema = z.object({
  retiredPlans: z.array(z.uuidv4()).max(128).optional(),
  retiredNotes: z.array(z.uuidv4()).max(128).optional(),
  planRemovalRevision: z.number().int().nonnegative().optional(),
  preferencesRevision: z.number().int().nonnegative().optional(),
  projects: projectSchema.optional(),
  cloud: cloudSchema.nullable().optional(),
  cloudSession: z.string().uuid().optional(),
  cloudControl: z.string().uuid().optional(),
  ...memoryFields,
  preferences: z.string().max(2000),
  plans: z.array(planSchema).max(50),
  takeover: z.boolean(),
  shared: z.boolean(),
})

// Older clients supply a request ID without a revision. Keep only opaque IDs
// for recently removed records, never their contents or execution history.
function retire(state, key, id) {
  if (!z.uuidv4().safeParse(id).success) return
  state[key] = [id, ...(state[key] ?? [])].slice(0, 128)
}

/** Use the host's local calendar, skipping missed occurrences after sleep. */
export function nextDue(plan, now) {
  if (plan.repeat === 'once') return plan.due
  const next = new Date(plan.due)
  const days = plan.repeat === 'daily' ? 1 : 7
  const minute = plan.minute ?? minuteOfDay(plan.due)
  while (next.getTime() <= now) {
    // A spring-forward gap can shift one occurrence. Keep the original
    // wall time as the anchor for every subsequent occurrence.
    next.setDate(next.getDate() + days)
    next.setHours(Math.floor(minute / 60), minute % 60)
  }
  return next.getTime()
}

function collectRun(observer, sessionId, event) {
  const { type, data } = event
  if (type === 'turn/start') {
    observer.turn = { sessionId, number: data?.turn, ids: new Set() }
    return
  }
  const turn = observer.turn
  if (!turn || sessionId !== turn.sessionId) return
  if (type === 'user/message' && (event.surfaceOp === undefined || event.surfaceOp === 'append')
    && data?.source?.kind === 'personal-bot/schedule' && data.id) {
    turn.ids.add(data.id)
  }
  if (type === 'turn/end' && data?.turn === turn.number) {
    observer.turn = null
    if (turn.ids.size && data.reason?.kind) return { ids: turn.ids, reason: data.reason }
  }
}

export class PersonalAgenda {
  constructor(table) {
    this.table = table
    this.tail = Promise.resolve()
  }

  read() {
    return this.table?.get('owner') ?? { preferences: '', plans: [], takeover: false, shared: false }
  }

  // Single writer for panel edits, model proposals and timer claims.
  change(edit) {
    const pending = this.tail.then(async () => {
      const draft = structuredClone(this.read())
      const result = edit(draft)
      if (result !== false) await this.table.put('owner', personalSchema.parse(draft))
      return result
    })
    this.tail = pending.catch(() => {})
    return pending
  }

  edit(input, now = Date.now(), seen) {
    return this.change(state => {
      if ((input.action === 'cloud' || input.action === 'takeover') && input.cloudSession !== state.cloudSession) {
        throw new Error('Cloud connection changed')
      }
      switch (input.action) {
        case 'cloud':
          if (input.target === null) state.cloud = null
          else state.cloud = cloudSchema.parse(input.target)
          state.cloudSession = randomUUID()
          return
        case 'clearRecent':
          if (!state.recentMemory || state.recentMemory.updatedAt !== input.updatedAt) throw new Error('Memory changed')
          clearSummary(state)
          advanceMemory(state)
          return
        case 'clearMemories':
          if (input.memoryRevision !== (state.memoryRevision ?? 0)) throw new Error('Memory changed')
          for (const note of state.memories ?? []) if (!note.source) retire(state, 'retiredNotes', note.id)
          clearSummary(state)
          delete state.memories
          // Include queued turns, even when the provider has not returned yet.
          if (seen && (state.memoryCursor?.id !== seen.id || seen.number > state.memoryCursor.turn)) {
            state.memoryCursor = { id: seen.id, turn: seen.number }
          }
          advanceMemory(state)
          return
        case 'remember':
        case 'forget': {
          const notes = state.memories ??= []
          const creating = input.action === 'remember' && input.id === undefined
          const id = creating ? (input.requestId === undefined ? randomUUID() : z.uuidv4().parse(input.requestId)) : input.id
          let updatedAt = now
          if (creating) {
            if (state.retiredNotes?.includes(id)) throw new Error('Memory changed')
            const prior = notes.find(note => note.id === id)
            if (prior) {
              if (prior.source || prior.text !== input.text.trim()) throw new Error('Memory changed')
              return false
            }
            if (input.memoryRevision !== undefined && input.memoryRevision !== (state.memoryRevision ?? 0)) {
              throw new Error('Memory changed')
            }
          } else {
            const index = notes.findIndex(note => note.id === input.id)
            if (index < 0 || notes[index].updatedAt !== input.updatedAt) throw new Error('Memory changed')
            updatedAt = Math.max(updatedAt, notes[index].updatedAt + 1)
            if (!notes[index].source && input.action === 'forget') retire(state, 'retiredNotes', id)
            notes.splice(index, 1)
            if (state.recentNoteIds?.includes(id)) clearSummary(state)
          }
          if (input.action === 'remember') notes.unshift({ id, text: input.text, updatedAt })
          advanceMemory(state)
          return
        }
        case 'preferences':
          if (state.preferences === input.text.trim()) return false
          if (input.preferencesRevision !== undefined && input.preferencesRevision !== (state.preferencesRevision ?? 0)) {
            throw new Error('Preferences changed')
          }
          state.preferences = input.text.trim()
          state.preferencesRevision = (state.preferencesRevision ?? 0) + 1
          return
        case 'takeover':
          // An old tab must not release a later takeover or inject keys
          // queued before the previous release, even on the same machine.
          if (input.cloudControl !== state.cloudControl) throw new Error('Desktop control changed')
          if (typeof input.value !== 'boolean') throw new Error('Invalid switch')
          if (state.takeover && !input.value) state.cloudControl = randomUUID()
          state.takeover = input.value
          return
        case 'autoMemory':
        case 'shared':
          if (typeof input.value !== 'boolean') throw new Error('Invalid switch')
          state[input.action] = input.value
          return
        case 'propose':
        case 'create': {
          const proposed = input.action === 'propose'
          // Reuse the id of this form submission when a client retries after
          // losing the HTTP response. Never re-arm an already consumed plan.
          const id = !proposed && input.requestId !== undefined ? z.uuidv4().parse(input.requestId) : randomUUID()
          const existing = state.plans.find(plan => plan.id === id)
          if (existing) {
            if (existing.due === Date.parse(input.at) && existing.text === input.text.trim()
                && existing.repeat === (input.repeat ?? 'once')) return existing
            throw new Error('Plan changed')
          }
          if (state.retiredPlans?.includes(id) || (!proposed && input.planRemovalRevision !== undefined &&
              input.planRemovalRevision !== (state.planRemovalRevision ?? 0))) throw new Error('Plan removed')
          const plan = planSchema.parse({
            id, ...schedule(input, now), revision: 0,
            enabled: !proposed, last: proposed ? 'draft' : 'waiting',
          })
          state.plans.push(plan)
          return plan
        }
        case 'reschedule':
        case 'remove':
        case 'enable': {
          const index = state.plans.findIndex(plan => plan.id === input.id)
          if (index < 0) throw new Error('Plan not found')
          const plan = state.plans[index]
          const version = plan.revision ?? 0
          if ((input.action === 'reschedule' || input.revision !== undefined) && version !== input.revision) throw new Error('Plan changed')
          plan.revision = version + 1
          if (input.action === 'remove') {
            retire(state, 'retiredPlans', plan.id)
            state.planRemovalRevision = (state.planRemovalRevision ?? 0) + 1
            state.plans.splice(index, 1)
          } else if (input.action === 'reschedule') {
            if (plan.repeat === 'once' && plan.lastAt !== undefined) throw new Error('Already attempted')
            const next = schedule(input, now)
            if (next.text !== plan.text) {
              for (const run of plan.runs ?? []) run.previous = true
            }
            Object.assign(plan, next)
            if (plan.last !== 'draft') plan.last = 'waiting'
            delete plan.lastAt
          } else {
            if (typeof input.value !== 'boolean') throw new Error('Invalid switch')
            if (input.value && plan.repeat === 'once' && plan.lastAt !== undefined) throw new Error('Already attempted')
            plan.enabled = input.value
            if (plan.last === 'draft') plan.last = 'waiting'
          }
          return
        }
        default: throw new Error('Unknown change')
      }
    })
  }

  // Resolve only messages actually claimed inside a turn. Neither a later
  // unrelated turn nor an accepted followup proves execution.
  settle(ids, reason) {
    if (!ids.size || !reason?.kind) return
    return this.applyOutcomes(new Map([...ids].map(id => [id, reason.kind === 'completed' ? 'finished' : 'interrupted'])))
  }

  applyOutcomes(outcomes) {
    if (!outcomes.size) return
    return this.change(state => {
      let changed = false
      for (const plan of state.plans) {
        for (const run of plan.runs ?? []) {
          const status = outcomes.get(run.messageId)
          if (!status || status === run.status || !['sent', 'unconfirmed'].includes(run.status)) continue
          run.status = status
          if (run === plan.runs[0] && plan.lastAt === run.at) {
            plan.last = status === 'canceled' ? 'failed' : status === 'unconfirmed' ? 'unconfirmed' : 'sent'
          }
          changed = true
        }
      }
      return changed
    })
  }

  observe(sessionId, event) {
    const result = collectRun(this, sessionId, event)
    if (result) return this.settle(result.ids, result.reason)
  }

  pendingRuns() {
    return this.read().plans.flatMap(plan => (plan.runs ?? [])
      .filter(run => ['sent', 'unconfirmed'].includes(run.status)))
  }

  async recoverRuns(readEvents, current = () => true) {
    const pending = new Map(this.pendingRuns().map(run => [run.messageId, run]))
    if (!pending.size) return
    const events = await readEvents()
    if (!current()) return
    const evidence = inboxEvidence(events)
    const outcomes = new Map()
    for (const [id, run] of pending) {
      const state = evidence(id, 'personal-bot/schedule')
      if (state === 'canceled') outcomes.set(id, 'canceled')
      else if (['pending', 'claimed', 'recorded'].includes(state)) outcomes.set(id, 'sent')
      else if (state === null && Date.now() - run.at >= 300_000) outcomes.set(id, 'unconfirmed')
    }
    // Replay in isolation so live events arriving during the read are safe.
    const replay = {}
    for (const event of events) {
      const result = collectRun(replay, 'history', event)
      if (!result) continue
      for (const id of result.ids) {
        if (pending.has(id)) outcomes.set(id, result.reason.kind === 'completed' ? 'finished' : 'interrupted')
      }
    }
    await this.applyOutcomes(outcomes)
  }

  async tick(deliver, now = Date.now()) {
    if (this.ticking || !this.table) return
    this.ticking = true
    try {
      for (const item of this.read().plans) {
        if (!item.enabled || item.due > now) continue
        // Claim durably before the external effect. Never replay a possibly
        // delivered occurrence after a crash or a lost receipt.
        const claimed = await this.change(state => {
          const plan = state.plans.find(row => row.id === item.id)
          if (!plan?.enabled || plan.due > now) return false
          plan.revision = (plan.revision ?? 0) + 1
          plan.minute ??= minuteOfDay(plan.due)
          const run = { at: now, due: plan.due, messageId: randomUUID(), status: 'unconfirmed' }
          plan.runs = [run, ...(plan.runs ?? [])].slice(0, 10)
          plan.last = 'unconfirmed'
          plan.lastAt = now
          plan.enabled = plan.repeat !== 'once'
          plan.due = nextDue(plan, now)
          return plan
        })
        if (!claimed) continue
        let last = 'unconfirmed'
        try {
          last = await deliver(claimed) ? 'sent' : 'failed'
        } catch { /* The delivery may have happened. */ }
        await this.change(state => {
          const plan = state.plans.find(row => row.id === item.id)
          const run = plan?.runs?.find(row => row.messageId === claimed.runs[0].messageId)
          if (!run || run.status !== 'unconfirmed') return false
          run.status = last
          if (plan.lastAt === now) plan.last = last
        })
      }
    } finally {
      this.ticking = false
    }
  }
}

// Only the owner's UI can settle these short-lived requests. Do not persist
// secrets, message bodies or a reusable approval token.
const approvalLifetimeMs = 120000

export class Confirmations {
  pending = new Map()

  ask(summary, signal) {
    signal?.throwIfAborted?.()
    if (this.pending.size >= 10) throw new Error('Too many pending requests')
    const id = randomUUID()
    const expiresAt = Date.now() + approvalLifetimeMs
    return new Promise((resolve, reject) => {
      const finish = allowed => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (allowed) resolve()
        else reject(new Error('Action declined, expired or interrupted'))
      }
      const cancel = () => finish(false)
      const timer = setTimeout(cancel, approvalLifetimeMs)
      timer.unref?.()
      this.pending.set(id, { view: { ...summary, id }, expiresAt, finish })
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }

  list(project = view => view) {
    const now = Date.now()
    const active = []
    for (const entry of this.pending.values()) {
      if (now >= entry.expiresAt) entry.finish(false)
      else active.push(project(entry.view, entry.expiresAt - now))
    }
    return active
  }
  settle(id, allowed) {
    const request = this.pending.get(id)
    // On wake, a queued HTTP request can run before the expiry timer.
    if (!request || Date.now() >= request.expiresAt) {
      request?.finish(false)
      throw new Error('This request expired')
    }
    request.finish(allowed === true)
  }
  close() {
    for (const request of this.pending.values()) request.finish(false)
  }
}
