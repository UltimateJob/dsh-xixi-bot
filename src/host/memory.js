import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { candidates, canonical, distill, excludedReply, preferenceOnly, requestedMemory, safeInput, terms, withoutLocalLinks } from './memory-model.js'

const source = z.enum(['bot', 'local', 'model'])
export const memoryFields = {
  autoMemory: z.boolean().optional(),
  memoryRevision: z.number().int().nonnegative().optional(),
  recentNoteIds: z.array(z.string()).max(3).optional(),
  memoryCursor: z.object({ id: z.string(), turn: z.number().int().nonnegative() }).optional(),
  recentMemory: z.object({
    text: z.string().trim().min(1).max(400),
    updatedAt: z.number().int(), source,
  }).optional(),
  memories: z.array(z.object({
    id: z.string(), text: z.string().trim().min(1).max(600), updatedAt: z.number().int(),
    source: source.optional(),
  })).max(50).optional(),
}

// Legacy automatic notes remain available for owner review in storage. They
// must not re-enter the assistant's context or become model input.
export function cleanMemoryState(state) {
  const { memoryCursor, memoryRevision, recentNoteIds, projects, retiredNotes, retiredPlans,
    planRemovalRevision, preferencesRevision, memories = [], recentMemory, ...rest } = state
  return {
    ...rest,
    memories: memories.filter(note => !note.source || note.source === 'model'),
    ...(recentMemory && recentMemory.source !== 'local' ? { recentMemory } : {}),
  }
}

export function clearSummary(state) {
  delete state.recentMemory
  delete state.recentNoteIds
}

export function advanceMemory(state) {
  state.memoryRevision = (state.memoryRevision ?? 0) + 1
}

function directText(content) {
  if (typeof content === 'string') return content.trim()
  // Mixed attachment / document blocks are not direct owner statements.
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return ''
  return typeof content[0].text === 'string' ? content[0].text.trim() : ''
}

function readReply(turn, data) {
  const message = data?.message
  if (data?.turn !== turn.number || message?.role !== 'assistant' || message.source?.kind !== 'model') return
  turn.assistant = null
  if (data.interrupted) return
  const blocks = message.content
  if (!Array.isArray(blocks) || blocks.some(block => !['text', 'reasoning'].includes(block?.type))) return
  // No reasoning, replayState, tool arguments/results or intermediate replies.
  const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n').trim()
  if (!text || text.length > 6000 || excludedReply(text)) return
  const cleaned = withoutLocalLinks(text)
  // Native links may include angle brackets or a random workspace ID. Only
  // exempt exact paths delivered in this turn from the original screening.
  const safe = safeInput(cleaned) && (turn.resumed || safeInput(turn.delivered ? withoutLocalLinks(text, turn.delivered) : text))
  turn.preferenceOnly = safe && cleaned === text ? undefined : preferenceOnly(turn.human, cleaned)
  if (!safe && !turn.preferenceOnly) return
  const { provider, model } = message.source
  turn.route = provider && model ? { provider, model } : null
  turn.assistant = turn.preferenceOnly ? '' : cleaned
}

function alreadySaved(state, turn) {
  return state.memoryCursor?.id === turn.id && state.memoryCursor.turn >= turn.number
}

function sameTopic(previous, next, evidence) {
  const topic = terms(previous)
  const human = terms(evidence)
  return [...terms(next)].some(word => topic.has(word) && human.has(word))
}

function duplicate(a, b) {
  if (canonical(a) === canonical(b)) return true
  const left = terms(a)
  const right = terms(b)
  const common = [...left].filter(word => right.has(word)).length
  return common >= 2 && common >= 0.75 * Math.min(left.size, right.size)
}

function saveLong(state, previous, items, now, linked) {
  if (!items.length) return false
  const notes = state.memories ??= []
  const live = cleanMemoryState(state).memories
  const edits = items.filter(item => item.replace != null)
  if (edits.length) {
    // Never let an ambiguous proposal update multiple notes or silently
    // degrade into an insertion. Preserve identity, ordering and owner edits.
    if (items.length !== 1) return false
    const { text, evidence, replace } = edits[0]
    const old = previous[replace - 1]
    if (!old || !sameTopic(old.text, text, evidence)) return false
    const note = notes.find(candidate => candidate.id === old.id)
    if (note?.source !== 'model' || note.updatedAt !== old.updatedAt || note.text !== old.text) return false
    if (canonical(note.text) === canonical(text) || live.some(other => other !== note && duplicate(other.text, text))) return false
    note.text = text
    note.updatedAt = Math.max(note.updatedAt + 1, now)
    linked.push(note.id)
    return true
  }
  let added = false
  for (const { text } of items) {
    if (notes.length >= 50) break
    if (live.some(note => duplicate(note.text, text))) continue
    const note = { id: randomUUID(), text, updatedAt: now, source: 'model' }
    notes.unshift(note)
    live.push(note)
    linked.push(note.id)
    added = true
  }
  return added
}

function commit(state, turn, result, previous) {
  const now = Math.max(Date.now(), (state.recentMemory?.updatedAt ?? 0) + 1)
  const linked = []
  const changed = saveLong(state, previous, result.long, now, linked)
  if (!result.recent && !changed) return false
  // Only associate notes written by this exact extraction. Never infer
  // deletion targets from shared keywords or neighboring timestamps.
  if (result.recent || linked.some(id => state.recentNoteIds?.includes(id))) clearSummary(state)
  if (result.recent) {
    state.recentMemory = { text: result.recent, updatedAt: now, source: 'model' }
    if (linked.length) state.recentNoteIds = linked
  }
  advanceMemory(state)
  state.memoryCursor = { id: turn.id, turn: turn.number }
  return changed ? 'long' : 'recent'
}

// Observe only live events. Serialize model calls in completion order without
// holding the agenda writer while waiting on a provider. Reset invalidates
// queued work as well as an outstanding request, including a late response.
export class ConversationMemory {
  constructor(agenda, { ctx, isCurrent = () => true, timeoutMs = 25000 } = {}) {
    this.agenda = agenda
    this.ctx = ctx
    this.isCurrent = isCurrent
    this.timeoutMs = timeoutMs
    this.tail = Promise.resolve()
    this.epoch = 0
    this.queued = 0
    this.last = { phase: 'idle', reason: null, updatedAt: null }
  }

  status() {
    const phase = this.agenda.read().autoMemory === false ? 'paused' : this.queued ? 'pending' : this.last.phase
    return { phase, reason: phase === this.last.phase ? this.last.reason : null, updatedAt: this.last.updatedAt,
      ...(phase === this.last.phase && this.last.preference && { preference: this.last.preference }) }
  }

  report(phase, reason = null, preference) {
    this.last = { phase, reason, updatedAt: Date.now() }
    if (preference) this.last.preference = preference
  }

  reset() {
    this.turn = null
    this.epoch++
    this.queued = 0
    this.active?.abort()
    this.report('idle')
  }

  observe(id, event) {
    if (!this.agenda.table || !this.isCurrent(id)) return
    const state = this.agenda.read()
    if (state.autoMemory === false) return
    const { type, data, surfaceOp } = event
    if (type === 'turn/start') {
      const number = data?.turn
      if (!Number.isSafeInteger(number) || number < 0 || (this.seen?.id === id && this.seen.number >= number)) return
      this.seen = { id, number }
      this.turn = alreadySaved(state, this.seen) ? null : { id, number, human: [], epoch: this.epoch }
      return
    }
    const turn = this.turn
    if (!turn || turn.id !== id) return
    if (type === 'deliverables/presented' && Array.isArray(data?.files)) {
      const paths = turn.delivered ??= new Set()
      for (const file of data.files.slice(0, 30)) {
        if (paths.size < 30 && typeof file?.path === 'string' && file.path.length <= 1024) paths.add(file.path)
      }
      return
    }
    if (type === 'user/message' || type === 'assistant/message') {
      if (surfaceOp !== undefined && surfaceOp !== 'append') return
      if (type === 'assistant/message') return readReply(turn, data)
      if (data?.role !== 'user') return
      if (data.source?.kind === 'personal-bot/resume') {
        // A button is not owner-authored evidence. Only refresh the recent
        // summary if the immediately preceding turn passed memory checks.
        turn.resumed = !turn.human.length && state.memoryCursor?.id === id &&
          state.memoryCursor.turn === turn.number - 1 && (!state.recentMemory || state.recentMemory.source === 'model')
        return
      }
      if (data.source?.kind !== 'user') return
      turn.resumed = false
      const text = directText(data.content)
      if (!text || text.length > 3000 || turn.human.length >= 3 || !safeInput(text)) {
        this.turn = null
        return this.report('skipped', 'private_input')
      }
      turn.human.push(text)
      turn.assistant = null
      return
    }
    if (type !== 'turn/end' || data?.turn !== turn.number) return
    this.turn = null
    if ((!turn.human.length && !turn.resumed) || data.reason?.kind !== 'completed') return
    turn.requested = requestedMemory(turn.human)
    if (turn.assistant == null) return this.report('skipped', 'no_safe_reply', turn.requested && 'unchanged')
    if (turn.preferenceOnly) turn.human = turn.preferenceOnly
    // Resolve a legacy event's missing route now. A later model switch must
    // not send an already queued conversation to a different provider.
    if (!turn.route) {
      const selected = this.ctx?.agents?.get?.(turn.id)?.model?.current?.()
      if (!selected?.provider || !selected?.model) return this.report('unavailable', 'no_model')
      turn.route = { provider: selected.provider, model: selected.model }
    }
    if (this.queued >= 6) return this.report('skipped', 'queue_full')

    this.queued++
    this.tail = this.tail.then(() => this.run(turn)).catch(() => {
      if (turn.epoch === this.epoch) this.report('failed', 'storage')
    }).finally(() => {
      if (turn.epoch === this.epoch) this.queued--
    })
    return this.tail
  }

  async run(turn) {
    // A pending owner edit may erase the comparison set or cancel this turn.
    await this.agenda.tail
    const current = state => turn.epoch === this.epoch && this.isCurrent(turn.id) &&
      state.autoMemory !== false && !alreadySaved(state, turn)
    const state = this.agenda.read()
    if (!current(state)) return
    const previous = turn.resumed ? [] : candidates(state, turn.human)
    const controller = new AbortController()
    const { signal } = controller
    this.active = controller
    // Enforce a deadline even if an adapter does not honor its AbortSignal.
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const stopped = new Promise(resolve => signal.addEventListener('abort',
      () => resolve({ phase: 'failed', reason: 'timeout' }), { once: true }))
    let result
    try {
      result = await Promise.race([distill(this.ctx, turn, signal, previous), stopped])
    } catch {
      // Provider errors can include prompt fragments or account details.
      result = { phase: 'failed', reason: 'model_error' }
    } finally {
      clearTimeout(timer)
      this.active = null
    }
    if (!current(this.agenda.read())) return
    if (result.phase) return this.report(result.phase, result.reason, turn.requested && 'unchanged')
    if (turn.resumed) result.long = []
    const written = await this.agenda.change(state => current(state) && commit(state, turn, result, previous))
    if (turn.epoch !== this.epoch) return
    const preference = turn.requested && (written === 'long' ? 'saved' : 'unchanged')
    if (written) this.report('updated', null, preference)
    else this.report('skipped', 'unchanged', preference)
  }
}
