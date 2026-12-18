import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, relative, sep } from 'node:path'
import { z } from 'zod'
import { safeInput } from './memory-model.js'

const checkpoint = z.object({
  turn: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  state: z.enum(['unconfirmed', 'interrupted', 'recorded', 'delivered']),
  progress: z.object({ completed: z.number().int().nonnegative(), total: z.number().int().positive() }).optional(),
  files: z.array(z.string().max(120)).max(5),
})
export const projectSchema = z.array(z.object({
  owner: z.string(), workspaceId: z.string(), title: z.string().min(1).max(128),
  ref: z.string().uuid(), revision: z.string().uuid(),
  history: z.array(checkpoint).min(1).max(3),
})).max(20)

function count(items) {
  if (!Array.isArray(items) || !items.length || items.some(item => !['pending', 'completed', 'in_progress'].includes(item?.status))) return
  return { completed: items.filter(item => item.status === 'completed').length, total: items.length }
}

// Only a successful workspace tool invocation binds a turn. Never infer a
// project from chat, the last active directory or a model-provided result.
export class ProjectJournal {
  constructor(agenda, allowed) {
    this.agenda = agenda
    this.allowed = allowed
  }

  observe(owner, { type, data }) {
    if (!this.agenda.table) return
    if (type === 'turn/start') {
      this.turn = Number.isSafeInteger(data?.turn) && data.turn >= 0
        ? { owner, number: data.turn, files: new Set() } : undefined
      return
    }
    const turn = this.turn
    if (!turn || owner !== turn.owner) return
    if (turn.ambiguous && type !== 'turn/end') return
    if (type === 'todo/write') {
      turn.progress = count(data?.todos)
    } else if (type === 'deliverables/presented' && turn.workspace && Array.isArray(data?.files)) {
      for (const file of data.files) {
        if (typeof file?.path !== 'string' || !isAbsolute(file.path)) continue
        const path = relative(turn.workspace.path, file.path)
        if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) continue
        turn.delivered = true
        const name = basename(path)
        if (name.length <= 120 && safeInput(name) && turn.files.size < 5) turn.files.add(name)
      }
    } else if (type === 'turn/end' && data?.turn === turn.number) {
      this.turn = undefined
      const reason = data.reason?.kind
      return this.record(turn, !reason ? 'unconfirmed' : reason !== 'completed' ? 'interrupted'
        : turn.delivered ? 'delivered' : 'recorded')
    } else return
    return this.record(turn, 'unconfirmed')
  }

  bind(turn, workspace) {
    if (!turn || this.turn !== turn || turn.ambiguous) return
    if (turn.workspace && turn.workspace.id !== workspace.id) {
      // An entire checklist cannot safely be attributed to either project.
      turn.ambiguous = true
      return this.record(turn, 'unconfirmed')
    }
    turn.workspace = workspace
    return this.record(turn, 'unconfirmed')
  }

  record(turn, state) {
    const workspace = turn.workspace
    if (!workspace || !this.agenda.table) return
    const owner = turn.owner
    const workspaceId = workspace.id
    const title = basename(workspace.path).normalize('NFC')
    const entry = { turn: turn.number, at: Date.now(), state, files: [...turn.files] }
    if (!turn.ambiguous && turn.progress) entry.progress = turn.progress
    if (turn.ambiguous && state !== 'unconfirmed') return
    return this.agenda.change(draft => {
      if (!this.allowed(owner, workspaceId)) return false
      const projects = draft.projects ?? []
      const index = projects.findIndex(row => row.workspaceId === workspaceId && row.owner === owner)
      const previous = projects[index]
      if (previous && previous.history[0].turn > entry.turn) return false
      const history = [entry, ...(previous?.history ?? []).filter(item => item.turn !== entry.turn)].slice(0, 3)
      if (index >= 0) projects.splice(index, 1)
      projects.unshift({ owner, workspaceId, title, ref: previous?.ref ?? randomUUID(), revision: randomUUID(), history })
      draft.projects = projects.slice(0, 20)
    })
  }

  list() {
    return (this.agenda.read().projects ?? []).filter(row => this.allowed(row.owner, row.workspaceId))
      .map(({ ref, revision, title, history, workspaceId }) => {
        const active = this.turn?.workspace?.id === workspaceId && !this.turn.ambiguous && this.turn.number === history[0].turn
        return { ref, revision, title, history, active: Boolean(active) }
      })
  }

  lookup(project) {
    const rows = this.list()
    const matches = rows.filter(row => project === 'id:' + row.ref || project === 'id:' + row.ref.slice(0, 8) || row.title === project)
    if (matches.length !== 1) return { project: null, progress: null }
    const { ref, title, history, active } = matches[0]
    return { project: { ref, title, active, history }, progress: history[0].progress ?? null }
  }

  forget(ref, revision) {
    return this.agenda.change(draft => {
      const item = this.list().find(row => row.ref === ref)
      if (!item || item.active || item.revision !== revision) throw new Error('Project changed')
      draft.projects = draft.projects.filter(row => row.ref !== ref)
    })
  }
}
