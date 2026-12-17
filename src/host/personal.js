import { randomUUID } from 'node:crypto'
import { memoryFields } from './memory.js'
import { cloudSchema } from './cloud.js'
import { z } from 'zod'

const planSchema = z.object({
  id: z.string(), text: z.string().min(1).max(1000),
  repeat: z.enum(['once', 'daily', 'weekly']),
  due: z.number().int(), enabled: z.boolean(),
  last: z.enum(['draft', 'waiting', 'unconfirmed', 'sent', 'failed']),
  lastAt: z.number().int().optional(),
})

export const personalSchema = z.object({
  cloud: cloudSchema.nullable().optional(),
  ...memoryFields,
  preferences: z.string().max(2000),
  plans: z.array(planSchema).max(50),
  takeover: z.boolean(),
  shared: z.boolean(),
})

/** Use the host's local calendar, skipping missed occurrences after sleep. */
export function nextDue(plan, now) {
  if (plan.repeat === 'once') return plan.due
  const next = new Date(plan.due)
  const days = plan.repeat === 'daily' ? 1 : 7
  while (next.getTime() <= now) next.setDate(next.getDate() + days)
  return next.getTime()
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

  edit(input, now = Date.now()) {
    return this.change(state => {
      switch (input.action) {
        case 'cloud':
          if (input.target === null) state.cloud = null
          else state.cloud = cloudSchema.parse(input.target)
          return
        case 'clearRecent':
          if (!state.recentMemory || state.recentMemory.updatedAt !== input.updatedAt) throw new Error('Memory changed')
          delete state.recentMemory
          return
        case 'remember':
        case 'forget': {
          const notes = state.memories ??= []
          let updatedAt = now
          if (input.id !== undefined || input.action === 'forget') {
            const index = notes.findIndex(note => note.id === input.id)
            if (index < 0 || notes[index].updatedAt !== input.updatedAt) throw new Error('Memory changed')
            updatedAt = Math.max(updatedAt, notes[index].updatedAt + 1)
            notes.splice(index, 1)
          }
          if (input.action === 'remember') notes.unshift({ id: input.id ?? randomUUID(), text: input.text, updatedAt })
          return
        }
        case 'preferences':
          state.preferences = input.text.trim()
          return
        case 'autoMemory':
        case 'takeover':
        case 'shared':
          if (typeof input.value !== 'boolean') throw new Error('Invalid switch')
          state[input.action] = input.value
          return
        case 'propose':
        case 'create': {
          const due = Date.parse(input.at)
          if (!Number.isFinite(due) || due <= now || due > now + 366 * 86400000) throw new Error('Choose a future time within a year')
          const proposed = input.action === 'propose'
          const plan = planSchema.parse({
            id: randomUUID(), text: input.text.trim(), due, repeat: input.repeat ?? 'once',
            enabled: !proposed, last: proposed ? 'draft' : 'waiting',
          })
          state.plans.push(plan)
          return plan
        }
        case 'remove':
        case 'enable': {
          const index = state.plans.findIndex(plan => plan.id === input.id)
          if (index < 0) throw new Error('Plan not found')
          if (input.action === 'remove') state.plans.splice(index, 1)
          else {
            const plan = state.plans[index]
            if (typeof input.value !== 'boolean') throw new Error('Invalid switch')
            if (input.value && plan.repeat === 'once' && plan.lastAt) throw new Error('Already attempted')
            plan.enabled = input.value
            if (plan.last === 'draft') plan.last = 'waiting'
          }
          return
        }
        default: throw new Error('Unknown change')
      }
    })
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
          if (!plan || plan.lastAt !== now) return false
          plan.last = last
        })
      }
    } finally {
      this.ticking = false
    }
  }
}

// Only the owner's UI can settle these short-lived requests. Do not persist
// secrets, message bodies or a reusable approval token.
export class Confirmations {
  pending = new Map()

  ask(summary, signal) {
    signal?.throwIfAborted?.()
    if (this.pending.size >= 10) throw new Error('Too many pending requests')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = allowed => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (allowed) resolve()
        else reject(new Error('Action declined, expired or interrupted'))
      }
      const cancel = () => finish(false)
      const timer = setTimeout(cancel, 120000)
      timer.unref?.()
      this.pending.set(id, { view: { id, ...summary }, finish })
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }

  list() { return Array.from(this.pending.values(), entry => entry.view) }
  settle(id, allowed) {
    const request = this.pending.get(id)
    if (!request) throw new Error('This request expired')
    request.finish(allowed === true)
  }
  close() {
    for (const request of this.pending.values()) request.finish(false)
  }
}
