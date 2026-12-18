/**
 * DSH Xixi Bot Host control plane.
 *
 * This service owns the single registered Bot profile, the task queue and
 * state machine, target/session reads, the tool Guard, and the optional
 * same-origin UI bridge. It is registered as `ctx.personalBot`.
 */
import { CloudSetup } from './pair.js'
import { CloudComputer } from './cloud.js'
import { createProject } from './workspace.js'
import { ProjectJournal } from './projects.js'
import { ConversationMemory, cleanMemoryState } from './memory.js'
import { rankedNotes } from './memory-model.js'
import { capabilityHint, connectorGuide, readCapabilities, visibleTools } from './capabilities.js'
import { ActivityFeed } from './activity.js'
import { inboxEvidence } from './inbox.js'
import { PersonalAgenda, Confirmations } from './personal.js'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, realpath, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hostname, platform } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import {
  ACTIVE_TASK_SET,
  BOT_AVATAR_KEY,
  BOT_ID,
  BOT_NAME,
  BOT_PRESET_ID,
  BOT_SESSION_ID,
  BOT_SESSION_ORIGIN,
  BOT_SESSION_TITLE,
  BOT_WORKSPACE_TITLE,
  ERROR_CODES,
  IN_FLIGHT_TASK_SET,
  INSTRUCTION_EXCERPT_CHARS,
  MAX_RECENT_RESULTS,
  ONBOARDING_MESSAGE_TEXT,
  RESULT_EXCERPT_CHARS,
  ONBOARDING_SOURCE_KIND,
  TASK_STATES,
} from './constants.js'
import { botHomeDirectory, normalizeConfig } from './config.js'
import { PersonalBotError, withStorageError } from './errors.js'
import { CONNECTORS, connectorById, normalizeConnectorConfig, runConnector } from './connectors.js'
import { createDesktopSession, desktopCall } from './desktop.js'
import { createAgentTextMessage, createTextUserMessage } from './messages.js'
import {
  allowsValue,
  assessTargetEligibility,
  guardVerdict,
  isOrdinaryHeader,
  isRegisteredBotCaller,
  resolveEffectivePreset,
  taskStateMatches,
  workspaceAllowed,
} from './policy.js'
import {
  activeTaskForTarget,
  claimedTurn,
  countInFlightTasks,
  describeTurnEnd,
  isInFlightState,
  isTerminalState,
  newTaskRecord,
  nextQueuedTask,
  pruneTaskRecords,
  queuedTasksForTarget,
  sendAdmissionError,
  transitionTask,
  turnEndSucceeded,
} from './tasks.js'
import {
  buildReadResult,
  formatTaskNotification,
  lastAssistantTextForTurn,
  truncateText,
} from './text.js'

const TARGET_ERROR_MESSAGES = {
  [ERROR_CODES.TARGET_UNAVAILABLE]: 'target session is not available',
  [ERROR_CODES.TARGET_SELF]: 'the calling session cannot be the target',
  [ERROR_CODES.TARGET_OPERATOR]: 'DSH Xixi Bot sessions are not valid task targets',
  [ERROR_CODES.QUEUE_FULL]: 'the target queue is full',
  [ERROR_CODES.TASK_NOT_FOUND]: 'task was not found',
}

// Bound only the operation itself. A timed-out lookup must never acquire a
// continuation that sends a message. A timed-out send has an unknown outcome.
async function boundedHostCall(promise, timeoutMs = 15000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Host response timed out')), timeoutMs)
    })])
  } finally { clearTimeout(timer) }
}

function noticeId(id) {
  return createHash('sha256').update(id).digest('hex').slice(0, 32)
}

function iso(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function invalidArgument(message) {
  return new PersonalBotError(ERROR_CODES.INVALID_ARGUMENT, message)
}

function requiredString(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalidArgument(`${name} must be a non-empty string`)
  }
  return value
}

function optionalString(value, name) {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw invalidArgument(`${name} must be a string`)
  return value
}

function boundedInteger(value, name, min, max, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw invalidArgument(`${name} must be an integer`)
  }
  if (value < min || value > max) {
    throw new PersonalBotError(ERROR_CODES.LIMIT_EXCEEDED, `${name} must be between ${min} and ${max}`)
  }
  return value
}

function publicBot(profile) {
  return {
    id: profile.id,
    name: profile.name,
    avatarKey: profile.avatarKey,
    presetId: profile.presetId,
    sessionId: profile.sessionId,
    workspaceId: profile.workspaceId ?? null,
  }
}

// DSH 0.2 has no side sessions. A durable, separate ID namespace keeps
// its registered top-level Bot out of the archive-and-fork migration.
const LEGACY_BOT_PREFIX = 'personal-bot-legacy-'

export class PersonalBotService {
  /**
   * @param {object} options
   * @param {object} options.ctx Cordis Host context
   * @param {object} [options.rawConfig]
   * @param {{get: Function, entries: Function, put: Function, update: Function, deleteMany: Function}} options.bots
   * @param {object} options.tasks
   * @param {{info?: Function, warn?: Function, error?: Function}} [options.logger]
   */
  constructor({ ctx, rawConfig, bots, tasks, connectors, personal, logger }) {
    this.ctx = ctx
    this.config = normalizeConfig(rawConfig)
    this.bots = bots
    this.tasks = tasks
    this.connectors = connectors ?? null
    /** The built-in desktop loop: timeline, revisions, decisions, timings. */
    this.desktop = createDesktopSession()
    this.feed = new ActivityFeed()
    this.agenda = new PersonalAgenda(personal)
    this.projects = new ProjectJournal(this.agenda, (owner, workspaceId) =>
      !this._disposed && owner === this.registeredBot()?.sessionId &&
      workspaceAllowed(this.config.allowedWorkspaceIds, workspaceId))
    this.memory = new ConversationMemory(this.agenda, {
      ctx,
      isCurrent: id => {
        if (this._disposed || this.registeredBot()?.sessionId !== id) return false
        const agent = ctx.agents?.get?.(id)
        return Boolean(agent && this.isRegisteredBot(agent))
      },
    })
    this.confirmations = new Confirmations()
    this.cloud = new CloudComputer(this.agenda, this.confirmations)
    this.cloudSetup = new CloudSetup(this.agenda, () => this.cloud.interrupt())
    if (this.agenda.read().takeover) this.desktop.interrupt('Owner has control')
    this.logger = logger ?? null
    /** @type {Promise<any>|null} */
    this._ensurePromise = null
    /** @type {Promise<void>|null} */
    this._pumpPromise = null
    this._pumpRequested = false
    this._targetChains = new Map()
    this._connectorVersions = new Map()
    this._notifyInFlight = new Set()
    this._nextPlanCheck = 0
    this._checkedRuns = new Set()
    /** Resolvers waiting for a target Session's next `turn/start`. */
    this._turnWaiters = new Map()
    this._lastPruneAt = 0
    this._disposed = false
    this._taskSequence = 0
    /** In-flight sidebar-hiding run; concurrent triggers join it. */
    this._hidePromise = null
    /** True while the registered Bot identity is being switched. */
    this._hiding = false
    /** Bot Session a hiding run is replacing; notifications still accept it. */
    this._botPredecessorSessionId = null
    for (const entry of this.tasks.entries()) {
      const value = entry[1]
      if (typeof value?.sequence === 'number') this._taskSequence = Math.max(this._taskSequence, value.sequence)
    }
    this.guard = (execution) => this._guardExecution(execution)
  }

  mountedTools() {
    try {
      const agent = this.ctx.agents?.get?.(this.registeredBot()?.sessionId)
      if (!agent || !this.isRegisteredBot(agent)) return null
      return visibleTools(this.ctx.tools, agent)
    } catch {
      // The tool registry can be temporarily unavailable during a reload.
      return null
    }
  }

  availableTools(mounted = this.mountedTools()) {
    if (!mounted || mounted.source === 'unknown') return null
    const { has, any } = mounted
    return {
      files: has('read'), shell: any('bash', 'pwsh'), web: has('web_fetch'),
      desktop: any('cua', 'cua_run_code', 'computer_use'),
    }
  }

  capabilities(agent, step) {
    this._assertRegisteredCaller(agent)
    return readCapabilities(this, agent, step)
  }

  capabilityContext(context) {
    // The preset may also be mounted on a child or an unrelated session.
    // A missing/ambiguous identity must never get owner-specific context.
    try {
      const agent = context.agent ?? context.scope
      if (!agent || (context.scope && context.scope !== agent)) return ''
      if (context.session && context.session.id !== agent.session?.id) return ''
      if (this._disposed || !this.isRegisteredBot(agent)) return ''
      return capabilityHint(readCapabilities(this, agent, context.toolStep, true))
    } catch { return '' }
  }

  connectorGuide(agent) {
    this._assertRegisteredCaller(agent)
    return connectorGuide(this.connectors)
  }

  async panelState() {
    // During host reload the activity log may be temporarily inaccessible.
    // Owner decisions, memory and plans remain available independently.
    const owner = this.registeredBot()?.sessionId
    const activity = await boundedHostCall(this.feed.read(this.ctx, owner), 800).catch(() => null)
    const state = this.personalState()
    if (activity && this.registeredBot()?.sessionId === owner) {
      const key = this.resumeKey(owner, activity)
      if (key) state.resumeKey = key
      const live = this.ctx.agents?.get?.(owner)
      if (live && (live.status === 'running' || live.status === 'stopping' ||
          live.inbox?.nextTurn?.length || live.inbox?.nextStep?.length)) state.sessionBusy = true
      try { state.canReveal = this.ctx.get?.('desktopFiles')?.hostDesktop?.()?.available === true } catch {}
      return { ...state, activity }
    }
    return { ...state, activity: null }
  }

  resumeKey(owner, activity) {
    if (!owner || !Number.isSafeInteger(activity?.resumeFrom) || this._disposed || this._hiding ||
        this._isArchived(owner) || this.agenda.read().takeover || this.registeredBot()?.sessionId !== owner ||
        this.confirmations.list(() => true).length ||
        activity.jobs?.some(job => ['running', 'stopping'].includes(job.status)) ||
        activity.agents?.some(child => ['running', 'stopping'].includes(child.status))) return
    const agent = this.ctx.agents?.get?.(owner)
    if (agent && (!this.isRegisteredBot(agent) || agent.status !== 'idle' ||
        agent.inbox?.nextTurn?.length || agent.inbox?.nextStep?.length)) return
    const key = noticeId(JSON.stringify([owner, activity.resumeFrom, activity.progress.at]))
    if (key !== this.resuming && key !== this.lastResume) return key
  }

  async resumeChecklist(key) {
    const owner = this.registeredBot()?.sessionId
    if (!owner || typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key) || this.resuming) throw invalidArgument('Checklist unavailable')
    const agent = this.ctx.agents?.get?.(owner) ??
      (await boundedHostCall(this.ctx.sessionController.resolveAgent(owner)))?.agent
    if (!agent || this.ctx.agents.get(owner) !== agent) throw invalidArgument('Session unavailable')
    const seq = agent.session.seq
    const activity = await boundedHostCall(this.feed.read(this.ctx, owner))
    if (this.resuming || !Number.isSafeInteger(seq) || agent.session.seq !== seq ||
        this.ctx.agents.get(owner) !== agent || this.resumeKey(owner, activity) !== key) {
      throw invalidArgument('Checklist changed')
    }
    // Reserve before entering the host. A lost acknowledgement must not
    // cause a second follow-up. The owner can still send a manual message.
    this.resuming = this.lastResume = key
    try {
      await boundedHostCall(agent.followup(createTextUserMessage({
        source: { kind: 'personal-bot/resume' },
        text: '用户点击了继续执行。先用 personal_bot_agenda 的 progress 读取清单，核对原始要求、现有文件、后台任务和子智能体结果。仅继续未完成的步骤。不要重复派发、重做已交付内容或重试结果不明的操作。目标不明确或上一步结果不确定时先询问。此操作不新增任何权限，外发、破坏性和敏感操作仍须用户确认。',
      })))
    } finally {
      this.resuming = undefined
    }
  }

  personalState() {
    const { paused, revision, counts, timeline, latencyMs } = this.desktop.report()
    const remote = this.cloud.desktop.report()
    const state = this.agenda.read()
    const mounted = this.mountedTools()
    return {
      ...cleanMemoryState(state),
      projects: this.projects.list(),
      plans: state.plans.map(plan => plan.runs ? {
        ...plan, runs: plan.runs.map(run => ({ ...run, noticeId: noticeId(run.messageId) })),
      } : plan),
      legacyMemories: state.memories?.filter(note => note.source === 'local' || note.source === 'bot') ?? [],
      memoryRevision: state.memoryRevision ?? 0,
      planRemovalRevision: state.planRemovalRevision ?? 0,
      preferencesRevision: state.preferencesRevision ?? 0,
      recentNoteIds: state.recentNoteIds ?? [],
      hasHiddenSummary: state.recentMemory?.source === 'local',
      memoryStatus: this.memory.status(),
      planEditing: true,
      runtime: {
        capabilities: mounted?.has('personal_bot_capabilities') ?? null,
        cloud: mounted?.has('personal_bot_cloud') ?? null,
        todos: mounted?.has('todo_write') ?? null,
        present: mounted?.has('present') ?? null,
      },
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      tools: this.availableTools(mounted),
      desktop: { paused, revision, counts, latencyMs, timeline: timeline.slice(-5) },
      cloudSetup: this.cloudSetup.view(),
      cloudActivity: { counts: remote.counts, latencyMs: remote.latencyMs, timeline: remote.timeline.slice(-6) },
      requests: this.confirmations.list(view => ({ ...view, noticeId: noticeId(view.id) })),
    }
  }

  async ownerAction(input) {
    if (input.action === 'forgetProject') return this.projects.forget(input.ref, input.revision)
    if (input.action === 'resumeChecklist') return this.resumeChecklist(input.key)
    if (input.action === 'decide') return this.confirmations.settle(input.id, input.allow)
    if (input.action === 'retryNotice') {
      const sessionId = this.registeredBot()?.sessionId
      const previous = this.tasks.get(input.id)
      if (!sessionId || previous?.botSessionId !== sessionId || previous.notificationStatus !== 'failed'
        || !isTerminalState(previous.state)) throw invalidArgument('This receipt cannot be resent')
      // A failure can mean that only the acknowledgement was lost. A read
      // failure must not turn a user click into a second delivery.
      let accepted = false
      if (previous.notificationMessageId) {
        const { events } = await boundedHostCall(this.ctx.sessionQuery.readSession(sessionId))
        const proof = inboxEvidence(events)(previous.notificationMessageId, 'agent-message', previous.targetSessionId)
        if (proof === 'unavailable') throw invalidArgument('Cannot verify the previous receipt')
        accepted = ['pending', 'claimed', 'recorded'].includes(proof)
      }
      await this.tasks.update(input.id, task => {
        if (this._disposed || this.registeredBot()?.sessionId !== sessionId || task.botSessionId !== sessionId
          || task.notificationStatus !== 'failed' || task.notificationMessageId !== previous.notificationMessageId) {
          throw invalidArgument('This receipt cannot be resent')
        }
        return { ...task, notificationStatus: accepted ? 'sent' : 'pending', notificationError: null, updatedAt: Date.now() }
      })
      if (!accepted) this._scheduleNotification(input.id)
      return
    }
    const changed = await this.agenda.edit(input, Date.now(), this.memory.seen)
    if (changed !== false && ['autoMemory', 'clearRecent', 'clearMemories', 'forget', 'remember'].includes(input.action)) {
      this.memory.reset()
    }
    if (input.action === 'cloud') this.cloudSetup.cancel()
    if (input.action === 'cloud' || input.action === 'takeover') this.cloud.interrupt()
    if (input.action === 'takeover') {
      if (input.value) {
        this.desktop.interrupt('Owner took control')
        this.confirmations.close()
      } else this.desktop.resume()
    }
  }

  async cloudStep(agent, input, signal) {
    this._assertRegisteredCaller(agent)
    if (input.type !== 'status' && this.agenda.read().takeover) {
      throw invalidArgument('Owner has control. Stop cloud actions, including observation. Wait until the owner hands back control.')
    }
    try {
      if (input.type === 'setup') return this.cloudSetup.suggest(input)
      const result = await this.cloud.bot(agent, input, signal, this.ctx.get?.('attachments'))
      if (input.type !== 'status') return result
      const { draft, job } = this.cloudSetup.view()
      return { ...result, online: null, setup: draft ? 'awaiting_owner' : job?.stage ?? 'idle' }
    } catch (error) {
      if (error?.message === 'STALE_FRAME') {
        throw invalidArgument('No input was sent. Missing or stale frame_id. Observe again, verify the target, then include the new frame_id with the gesture.')
      }
      if (error?.message === 'INVALID_SCROLL') {
        throw invalidArgument('No scroll was sent. Include x, y, direction (up or down) and ticks (1 to 10) without a signed delta.')
      }
      if (input.type === 'check' && ['AUTH', 'HOST_KEY', 'OFFLINE', 'DESKTOP'].includes(error?.message)) {
        return { online: null, error: error.message }
      }
      throw invalidArgument('Cloud operation unavailable, interrupted or declined. Check owner controls and observe again before acting. Do not replay commands.')
    }
  }

  async createWorkspace(agent, title) {
    const { sessionId } = this._assertRegisteredCaller(agent)
    if (!this.config.allowedWorkspaceIds.includes('*')) throw invalidArgument('Workspace scope is restricted')
    const turn = this.projects.turn
    const workspace = await createProject(this.ctx.workspaceRegistry, title)
    if (turn?.owner === sessionId) {
      try { await this.projects.bind(turn, workspace) }
      catch { this._log('warn', 'Could not save project checkpoint') }
    }
    return workspace
  }

  async readProgress(agent) {
    const { sessionId } = this._assertRegisteredCaller(agent)
    const { progress } = await boundedHostCall(this.feed.read(this.ctx, sessionId))
    if (this._assertRegisteredCaller(agent).sessionId !== sessionId || this._disposed) {
      throw new PersonalBotError(ERROR_CODES.FORBIDDEN, 'Session changed while reading the checklist')
    }
    return { progress }
  }

  assistantPlan(agent, input) {
    if (input.operation === 'projects' || input.project !== undefined) {
      this._assertRegisteredCaller(agent)
      if (input.operation === 'projects') {
        return { projects: this.projects.list().map(({ ref, title, active, history }) =>
          ({ ref, title, active, at: history[0].at, state: history[0].state })) }
      }
      if (input.operation !== 'progress' || typeof input.project !== 'string' || !input.project.trim()) {
        throw invalidArgument('Choose a project for progress')
      }
      return this.projects.lookup(input.project.trim().normalize('NFC'))
    }
    if (input.operation === 'progress') return this.readProgress(agent)
    this._assertRegisteredCaller(agent)
    if (input.operation === 'propose') return this.agenda.edit({ ...input, action: 'propose' })
    const { preferences, plans, memories = [], recentMemory, autoMemory = true } = cleanMemoryState(this.agenda.read())
    if (input.operation !== 'read') throw invalidArgument('Unknown agenda operation')
    if (input.topic !== undefined) {
      const topic = requiredString(input.topic, 'topic').trim()
      if (topic.length > 120) throw invalidArgument('Choose a shorter memory topic')
      const matches = rankedNotes(memories, topic)
      // Only return matched text. Do not bring unrelated plans, IDs or owner
      // preferences into a turn that asked about one particular convention.
      return {
        memories: matches.slice(0, 6).map(({ text }) => ({ text })),
        more: matches.length > 6,
      }
    }
    // The model needs only the current schedule and last turn outcome.
    const summary = plans.map(({ runs, revision, minute, ...plan }) => ({
      ...plan, outcome: runs?.length && plan.lastAt === runs[0].at ? runs[0].status : plan.last,
    }))
    return { preferences, memories, recentMemory, autoMemory, plans: summary, now: new Date().toISOString(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }
  }

  async deliverPlan(plan, resolveTimeoutMs = 15000) {
    const id = this.registeredBot()?.sessionId
    if (!id || this._disposed || this._isArchived(id)) return false
    let agent
    try {
      const found = await boundedHostCall(this.ctx.sessionController.resolveAgent(id), resolveTimeoutMs)
      agent = found?.agent
    } catch { return false }
    if (!agent || this._disposed || this._hiding || this._isArchived(id) || !this.isRegisteredBot(agent)) return false
    // Owner changes made during session resolution supersede this delivery.
    const current = this.agenda.read().plans.find(item => item.id === plan.id)
    if (!current || current.revision !== plan.revision) return false
    await boundedHostCall(agent.followup(createTextUserMessage({
      id: plan.runs[0].messageId,
      source: { kind: 'personal-bot/schedule' },
      text: '用户已设置的定时事项。只执行以下事项，外发或破坏性操作仍须用户确认。\n' + plan.text,
    })))
    return true
  }

  async desktopStep(agent, input, signal) {
    this._assertRegisteredCaller(agent)
    if (!['observe', 'commit', 'result', 'interrupt', 'resume', 'report'].includes(input.operation)) {
      throw invalidArgument('Only the owner can approve actions')
    }
    const request = { ...input, frameId: input.frame_id, callId: input.call_id }
    if (input.operation === 'commit' && !input.frame_id) throw invalidArgument('A screen observation is required')
    if (this.agenda.read().takeover && !['result', 'report'].includes(input.operation)) {
      throw invalidArgument('Owner has control of the desktop')
    }
    const result = desktopCall(this.desktop, request)
    if (input.operation !== 'commit') return result
    // A confirmation is bound to this exact pending action, never a model-
    // supplied approval. Re-evaluate the frame after the owner responds.
    for (const [index, decision] of result.decisions.entries()) {
      if (decision.decision !== 'ASK_USER') continue
      const action = { ...input.actions[index], id: decision.id, revision: result.revision }
      const observation = this.desktop.report().timeline.find(row => row.frameId === result.frameId)
      const { id, revision, sensitive, ...details } = action
      await this.confirmations.ask({
        title: observation?.app || 'Desktop',
        body: JSON.stringify({ window: observation?.window, ...details }, null, 2), sessionId: agent.id,
      }, signal)
      const current = this.desktop.report()
      if (current.paused || current.frameId !== result.frameId || current.revision !== result.revision || this.agenda.read().takeover) {
        throw invalidArgument('Observe the desktop again')
      }
      signal?.throwIfAborted?.()
      result.decisions[index] = this.desktop.release(result.callId, result.frameId, action)
    }
    return result
  }

  async manageConnector(agent, operation, id, config, signal) {
    this._assertRegisteredCaller(agent)
    if (operation !== 'save' && operation !== 'remove') throw invalidArgument('Unknown connector change')
    const definition = this._connectorDefinition(id)
    const current = structuredClone(this._connectorRecord(id))
    const values = operation === 'save' ? structuredClone(config) : current?.config
    const fields = definition.fields.filter(field => !field.secret).map(field => [field.key, values?.[field.key]])
    await this.confirmations.ask({ title: operation + ' · ' + id, body: JSON.stringify(Object.fromEntries(fields)), sessionId: agent.id }, signal)
    this._assertRegisteredCaller(agent)
    signal?.throwIfAborted?.()
    if (!isDeepStrictEqual(this._connectorRecord(id), current)) throw invalidArgument('Connection changed')
    const { configured, status } = operation === 'save'
      ? await this.connectorSave(id, values)
      : await this.connectorRemove(id)
    return { id, configured, status }
  }

  async runOperation(agent, id, operation, args, signal) {
    const allowed = () => !this._disposed && Boolean(agent?.id) && (this.agenda.read().shared || this.isRegisteredBot(agent))
    if (!allowed()) throw invalidArgument('Connector sharing is disabled')
    if (['create_issue', 'send_message', 'send_mail'].includes(operation)) {
      const record = structuredClone(this._connectorRecord(id))
      if (!record) throw invalidArgument('Connector is not configured')
      // Bind the confirmation to the displayed payload and account even if
      // another save commits in the same millisecond.
      args = structuredClone(args)
      await this.confirmations.ask({ title: id + ' · ' + operation, body: JSON.stringify(args, null, 2), sessionId: agent?.id }, signal)
      if (!allowed() || !isDeepStrictEqual(this._connectorRecord(id), record)) throw invalidArgument('Connection changed')
    }
    signal?.throwIfAborted?.()
    return this.connectorCall(id, operation, args)
  }

  // ---------------------------------------------------------------------
  // Connectors
  // ---------------------------------------------------------------------

  /** Every connector the platform offers, without any credential. */
  connectorsList() {
    return CONNECTORS.map((definition) => this._connectorView(definition))
  }

  _connectorRecord(id) {
    try {
      return this.connectors?.get(id) ?? null
    } catch {
      return null
    }
  }

  _connectorView(definition) {
    const record = this._connectorRecord(definition.id)
    return {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      guide: definition.guide,
      fields: definition.fields,
      configured: Boolean(record),
      status: record?.status ?? 'untested',
      // A pre-upgrade failure may contain unfiltered provider text.
      message: record?.status === 'error' ? 'Connector verification failed' : record?.message ?? null,
      // Everything but the secrets, so the form can show what is stored.
      values: record
        ? Object.fromEntries(definition.fields.filter((field) => !field.secret).map((field) => [
            field.key,
            field.boolean ? record.config[field.key] === true : (typeof record.config[field.key] === 'string' ? record.config[field.key] : ''),
          ]))
        : {},
    }
  }

  _connectorDefinition(id) {
    const definition = connectorById(id)
    if (!definition) throw new PersonalBotError(ERROR_CODES.INVALID_ARGUMENT, `unknown connector "${id}"`)
    if (!this.connectors) throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, 'connector storage is not ready')
    return definition
  }

  async _connectorProve(definition, record, saving = false) {
    const id = definition.id
    const version = Symbol(id)
    this._connectorVersions.set(id, version)
    let status = 'ok'
    let message = null
    try {
      message = await runConnector(definition, record.config, 'test', {})
    } catch (error) {
      status = 'error'
      message = error instanceof Error ? error.message : String(error)
    }
    const next = { ...record, status, message, updatedAt: Date.now() }
    // An old network response must never resurrect a removed credential.
    return this._withTargetLock(this._connectorKey(id), async () => {
      if (this._connectorVersions.get(id) !== version) {
        if (saving) throw invalidArgument('Connection changed')
        return this._connectorView(definition)
      }
      if (saving && status === 'error') {
        return { ...this._connectorView(definition), status, message }
      }
      await withStorageError(() => this.connectors.put(id, next))
      return this._connectorView(definition)
    })
  }

  _connectorKey(id) {
    this._connectorKeys ??= new Map()
    if (!this._connectorKeys.has(id)) this._connectorKeys.set(id, Symbol(id))
    return this._connectorKeys.get(id)
  }

  /** Store one connector's credentials and prove them with one call. */
  async connectorSave(id, input) {
    const definition = this._connectorDefinition(id)
    const previous = this._connectorRecord(id)
    let config
    try {
      config = normalizeConnectorConfig(definition, input, previous?.config ?? null)
    } catch (error) {
      throw new PersonalBotError(ERROR_CODES.INVALID_ARGUMENT, error instanceof Error ? error.message : String(error))
    }
    if (previous && definition.fields.some(field => !field.secret && config[field.key] !== previous.config[field.key])
        && definition.fields.some(field => field.secret && previous.config[field.key]
          && !(typeof input?.[field.key] === 'string' && input[field.key].trim()))) {
      throw invalidArgument('Re-enter credentials when changing connection settings')
    }
    return this._connectorProve(definition, { id, config, status: 'untested', message: null, updatedAt: Date.now() }, true)
  }

  /** Prove stored credentials again. */
  async connectorTest(id) {
    const definition = this._connectorDefinition(id)
    const record = this._connectorRecord(id)
    if (!record) throw new PersonalBotError(ERROR_CODES.INVALID_ARGUMENT, `connector "${id}" is not configured`)
    return this._connectorProve(definition, record)
  }

  async connectorRemove(id) {
    const definition = this._connectorDefinition(id)
    this._connectorVersions.delete(id)
    await this._withTargetLock(this._connectorKey(id), () => withStorageError(() => this.connectors.delete(id)))
    return this._connectorView(definition)
  }

  /** Run one connector operation with the stored credentials. */
  async connectorCall(id, toolName, args) {
    const definition = this._connectorDefinition(id)
    const record = this._connectorRecord(id)
    if (!record) {
      throw new PersonalBotError(ERROR_CODES.INVALID_ARGUMENT, `connector "${id}" is not configured; connect it in the DSH Xixi Bot panel`)
    }
    return runConnector(definition, record.config, toolName, args)
  }

  // ---------------------------------------------------------------------
  // Logging / lifecycle
  // ---------------------------------------------------------------------

  _log(level, message) {
    try {
      const sink = this.logger
      if (sink && typeof sink[level] === 'function') sink[level](`[dsh-xixi-bot] ${message}`)
    } catch {
      // Logging must never break control flow.
    }
  }

  dispose() {
    this._disposed = true
    this.memory.reset()
    this.cloudSetup.cancel()
    this.cloud.interrupt()
    clearInterval(this._maintenance)
    clearInterval(this._clock)
    this.confirmations.close()
    for (const waiters of this._turnWaiters.values()) {
      for (const waiter of [...waiters]) waiter.cancel()
    }
  }

  // ---------------------------------------------------------------------
  // Caller identity and the tool Guard
  // ---------------------------------------------------------------------

  registeredBot() {
    try {
      return this.bots.get(BOT_ID) ?? null
    } catch {
      return null
    }
  }

  _safePresetForSession(session) {
    try {
      return this.ctx.agentPresets?.presetForSession?.(session) ?? null
    } catch {
      return null
    }
  }

  _safeComposedPreset(agentCtx) {
    try {
      return this.ctx.agentPresets?.composedPreset?.(agentCtx) ?? null
    } catch {
      return null
    }
  }

  _effectivePresetForAgent(agent) {
    const session = agent?.session
    return resolveEffectivePreset({
      recordedPreset: session ? this._safePresetForSession(session) : null,
      composedPreset: agent ? this._safeComposedPreset(agent.ctx) : null,
      headerPreset: session?.header?.agentPreset ?? null,
    })
  }

  /** Public helper used by the Host guard and tests. */
  currentPresetOf(agent) {
    return this._effectivePresetForAgent(agent)
  }

  /** Public helper: is this live Agent the registered Bot right now? */
  isRegisteredBot(agent) {
    return isRegisteredBotCaller(this._callerSnapshot(agent), this.registeredBot())
  }

  _callerSnapshot(agent) {
    if (!agent) return null
    const session = agent?.session
    const sessionId = String(session?.id ?? agent.id)
    return {
      agentId: String(agent.id),
      sessionId,
      origin: session?.header?.origin ?? null,
      headerPreset: session?.header?.agentPreset ?? null,
      recordedPreset: session ? this._safePresetForSession(session) : null,
      composedPreset: this._safeComposedPreset(agent.ctx),
      presetId: this._effectivePresetForAgent(agent),
    }
  }

  _assertRegisteredCaller(agent) {
    if (!agent) {
      throw new PersonalBotError(ERROR_CODES.FORBIDDEN, 'only the registered DSH Xixi Bot may use this tool')
    }
    const caller = this._callerSnapshot(agent)
    if (!isRegisteredBotCaller(caller, this.registeredBot())) {
      throw new PersonalBotError(ERROR_CODES.FORBIDDEN, 'only the registered DSH Xixi Bot may use this tool')
    }
    return caller
  }

  _guardExecution(execution) {
    try {
      const caller = this._callerSnapshot(execution?.agent)
      if (/^(cua(?:_|$)|computer_use)/.test(execution?.name) && isRegisteredBotCaller(caller, this.registeredBot())
          && this.agenda.read().takeover) {
        return { reason: 'Owner has control of the desktop' }
      }
      const decision = guardVerdict({
        toolName: execution?.name,
        caller,
        botProfile: this.registeredBot(),
      })
      if (!decision) return undefined
      return {
        reason: `${decision.code}: ${decision.message}`,
        info: { name: 'PersonalBotError', code: decision.code },
      }
    } catch {
      // Fail closed for management tools if identity inspection itself fails.
      if (/^(cua(?:_|$)|computer_use)/.test(execution?.name)) return { reason: 'Cannot verify desktop control' }
      if (typeof execution?.name === 'string' && execution.name.startsWith('personal_bot_')) {
        return {
          reason: `${ERROR_CODES.FORBIDDEN}: only the registered DSH Xixi Bot may use this tool`,
          info: { name: 'PersonalBotError', code: ERROR_CODES.FORBIDDEN },
        }
      }
      return undefined
    }
  }

  // ---------------------------------------------------------------------
  // Session / workspace data helpers
  // ---------------------------------------------------------------------

  async _listSessionRecords() {
    try {
      return await this.ctx.sessionQuery.listSessions()
    } catch (error) {
      throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, 'session data is unavailable', { cause: error })
    }
  }

  _workspaceBySession() {
    const map = new Map()
    let workspaces = []
    try {
      workspaces = this.ctx.workspaceRegistry.list()
    } catch {
      return { map, workspaces: [] }
    }
    for (const workspace of workspaces) {
      for (const sessionId of workspace.sessionIds ?? []) map.set(String(sessionId), workspace)
    }
    return { map, workspaces }
  }

  _presetForRecord(record) {
    const id = String(record.header.id)
    const agent = this.ctx.agents?.get?.(id)
    if (agent) return this._effectivePresetForAgent(agent)
    const session = this.ctx.sessions?.get?.(id)
    if (session) {
      return resolveEffectivePreset({
        recordedPreset: this._safePresetForSession(session),
        composedPreset: null,
        headerPreset: record.header.agentPreset ?? null,
      })
    }
    return record.header.agentPreset ?? null
  }

  _sessionStatus(sessionId) {
    const agent = this.ctx.agents?.get?.(sessionId)
    if (!agent) return 'cold'
    return agent.status === 'running' ? 'running' : 'idle'
  }

  _lastPromptAt(sessionId) {
    try {
      const session = this.ctx.sessions?.get?.(sessionId)
      if (!session) return 0
      const metadata = this.ctx.sessionQuery?.getListMetadata?.(session)
      return typeof metadata?.lastPromptAt === 'number' ? metadata.lastPromptAt : 0
    } catch {
      return 0
    }
  }

  _isArchived(sessionId) {
    try {
      return this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
    } catch {
      return false
    }
  }

  _recentResults(rows) {
    return rows.filter(task => isTerminalState(task.state))
      .sort((a, b) => (b.terminalAt ?? b.updatedAt ?? 0) - (a.terminalAt ?? a.updatedAt ?? 0))
      .slice(0, MAX_RECENT_RESULTS)
  }

  // Background clients need neither conversation text nor actionable request IDs.
  notices() {
    const profile = this.registeredBot()
    const tasks = profile ? this._recentResults(this._allTasks().filter(task => task.botSessionId === profile.sessionId))
      .map(task => ({ id: noticeId(task.taskId), state: task.state })) : []
    const plans = this.agenda.read().plans.flatMap(plan => (plan.runs ?? [])
      .filter(run => !run.previous && ['finished', 'failed', 'interrupted', 'canceled'].includes(run.status))
      .map(run => ({ id: noticeId(run.messageId), state: run.status })))
    const approvals = this.confirmations.list(({ id }, ttl) => ({ id: noticeId(id), ttl }))
    return { ok: true, tasks, plans, approvals }
  }

  /**
   * What the character panel shows next to the Bot: the machine the Bot runs
   * on, how many tasks it dispatched, the ones still in progress, and the
   * results it received. Read-only and bounded.
   * @returns {Promise<{ok: true, host: {hostname: string, platform: string}, counts: object, active: object[], results: object[]}>}
   */
  async characterStatus() {
    const host = { hostname: hostname(), platform: platform() }
    const profile = this.registeredBot()
    if (!profile) {
      return { ok: true, host, counts: { total: 0, active: 0, completed: 0, failed: 0, unknown: 0 }, active: [], results: [] }
    }
    let rows = []
    try {
      rows = this._allTasks()
    } catch (error) {
      throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, 'task data is unavailable', { cause: error })
    }
    const mine = rows.filter(task => task.botSessionId === profile.sessionId)
    const activeRows = mine
      .filter(task => !isTerminalState(task.state))
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.taskId.localeCompare(a.taskId))
      .slice(0, MAX_RECENT_RESULTS)
    const resultRows = this._recentResults(mine)
    const titles = await this._titleMap([...activeRows, ...resultRows].map(task => task.targetSessionId), 1200)
    const counts = {
      total: mine.length,
      active: mine.filter(task => !isTerminalState(task.state)).length,
      completed: mine.filter(task => task.state === 'completed').length,
      failed: mine.filter(task => task.state === 'failed').length,
      unknown: mine.filter(task => task.state === 'unknown').length,
    }
    const brief = task => ({
      taskId: task.taskId,
      targetSessionId: task.targetSessionId,
      targetTitle: titles.get(task.targetSessionId)?.title ?? null,
      state: task.state,
      instruction: truncateText(task.instruction ?? '', INSTRUCTION_EXCERPT_CHARS).text,
      createdAt: iso(task.createdAt),
    })
    return {
      ok: true,
      host,
      counts,
      active: activeRows.map(task => ({ ...brief(task), updatedAt: iso(task.updatedAt) })),
      results: resultRows.map(task => ({
        ...brief(task),
        noticeId: noticeId(task.taskId),
        notificationStatus: task.notificationStatus,
        resultText: truncateText(task.resultText ?? '', RESULT_EXCERPT_CHARS),
        resultEmpty: task.resultEmpty === true,
        failureReason: task.failureReason ?? null,
        deliveredAt: iso(task.deliveredAt),
        runningAt: iso(task.runningAt),
        terminalAt: iso(task.terminalAt ?? task.updatedAt),
      })),
    }
  }

  async _titleMap(sessionIds, timeoutMs) {
    const map = new Map()
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) return map
    try {
      const results = await boundedHostCall(this.ctx.sessionQuery.readTitleSnapshots([...new Set(sessionIds)]), timeoutMs)
      for (const result of results ?? []) {
        if (!result || result.status !== 'fulfilled') continue
        const title = result.value?.title
        if (title?.title) {
          map.set(String(result.sessionId), {
            title: title.title,
            updatedAt: typeof title.updatedAt === 'number' ? title.updatedAt : null,
          })
        }
      }
    } catch {
      // Titles are advisory; the caller falls back to a placeholder.
    }
    return map
  }

  _allTasks() {
    const list = []
    for (const entry of this.tasks.entries()) list.push(entry[1])
    return list
  }

  // ---------------------------------------------------------------------
  // UI methods
  // ---------------------------------------------------------------------

  async botState() {
    try {
      await this.hideRegisteredBot()
      const profile = this.registeredBot()
      if (!profile) return { ok: true, state: 'none' }
      const assessment = await this._assessBot(profile)
      return { ok: true, state: assessment.state, bot: publicBot(profile) }
    } catch (error) {
      this._log('warn', `botState failed: ${String(error?.message ?? error)}`)
      if (error instanceof PersonalBotError) return { ok: false, code: error.code, message: error.message }
      return { ok: false, code: ERROR_CODES.INTERNAL, message: 'Unable to read the DSH Xixi Bot state.' }
    }
  }

  async _assessBot(profile) {
    const records = await this._listSessionRecords()
    const record = records.find(candidate => String(candidate.header.id) === profile.sessionId)
    if (!record) return { state: 'invalid', reason: 'session-missing' }
    if (this._isArchived(profile.sessionId)) return { state: 'archived', reason: 'archived' }
    let snapshot
    try {
      snapshot = await this.ctx.sessionQuery.readSession(profile.sessionId)
    } catch (error) {
      throw new PersonalBotError(
        ERROR_CODES.STORAGE_UNAVAILABLE,
        'The DSH Xixi Bot session could not be read.',
        { cause: error },
      )
    }
    const liveAgent = this.ctx.agents?.get?.(profile.sessionId)
    const presetId = liveAgent
      ? this._effectivePresetForAgent(liveAgent)
      : this._presetFromEvents(snapshot.events, snapshot.session?.agentPreset ?? record.header.agentPreset ?? null)
    if (presetId !== BOT_PRESET_ID) return { state: 'invalid', reason: 'preset-changed' }
    if (!snapshot.events.some(event => event.type === 'turn/start')) {
      // A registered Bot whose onboarding turn never opened is not ready:
      // blank sessions can still be reused by generic session creation.
      return { state: 'invalid', reason: 'onboarding-pending' }
    }
    return { state: 'ready', reason: null }
  }

  _presetFromEvents(events, headerPreset) {
    let preset = headerPreset ?? null
    for (const event of events ?? []) {
      if (event?.type === 'agent-preset/selected' && typeof event.data?.agentPreset === 'string') {
        preset = event.data.agentPreset
      }
    }
    return preset
  }

  ensureBot() {
    if (this._ensurePromise !== null) return this._ensurePromise
    this._ensurePromise = this._ensureBot().finally(() => {
      this._ensurePromise = null
    })
    return this._ensurePromise
  }

  async _ensureBot() {
    try {
      await this.hideRegisteredBot()
      const existing = this.registeredBot()
      if (existing) {
        const assessment = await this._assessBot(existing)
        if (assessment.state === 'ready') {
          await this.hideRegisteredBot()
          return { ok: true, created: false, state: 'ready', bot: publicBot(this.registeredBot() ?? existing) }
        }
        if (assessment.state === 'archived') {
          return {
            ok: false,
            state: 'archived',
            code: ERROR_CODES.BOT_ARCHIVED,
            message: 'The DSH Xixi Bot session is archived. Restore it before using DSH Xixi Bot.',
            bot: publicBot(existing),
          }
        }
        if (assessment.state === 'invalid' && assessment.reason === 'onboarding-pending') {
          const onboarding = await this._startOnboarding(existing.sessionId)
          if (onboarding.started) {
            await this.hideRegisteredBot()
            return { ok: true, created: false, state: 'ready', bot: publicBot(this.registeredBot() ?? existing) }
          }
          this._log('warn', `onboarding turn did not start on the existing Bot session: ${String(onboarding.error ?? 'unknown')}`)
          return {
            ok: false,
            code: ERROR_CODES.BOT_ONBOARDING_FAILED,
            message: 'The registered DSH Xixi Bot session exists, but its onboarding turn could not be started. Retry ensure.',
          }
        }
        if (assessment.state === 'invalid' && assessment.reason !== 'session-missing') {
          return {
            ok: false,
            state: 'invalid',
            code: ERROR_CODES.BOT_INVALID,
            message: 'The registered DSH Xixi Bot session no longer uses the personal-bot preset.',
            bot: publicBot(existing),
          }
        }
      }
      const { profile, onboarding } = await this._provisionBot(existing)
      if (!onboarding.started) {
        this._log('warn', `onboarding turn did not start: ${String(onboarding.error ?? 'unknown')}`)
        return {
          ok: false,
          code: ERROR_CODES.BOT_ONBOARDING_FAILED,
          message: 'The DSH Xixi Bot session was created, but its onboarding turn could not be started. Retry ensure.',
        }
      }
      await this.hideRegisteredBot()
      return { ok: true, created: true, state: 'ready', bot: publicBot(this.registeredBot() ?? profile) }
    } catch (error) {
      this._log('warn', `ensureBot failed: ${String(error?.message ?? error)}`)
      if (error instanceof PersonalBotError) return { ok: false, code: error.code, message: error.message }
      return { ok: false, code: ERROR_CODES.INTERNAL, message: 'Unable to create the DSH Xixi Bot session.' }
    }
  }

  async _provisionBot(existing) {
    const homeDir = botHomeDirectory()
    try {
      await mkdir(homeDir, { recursive: true })
    } catch (error) {
      throw new PersonalBotError(
        ERROR_CODES.STORAGE_UNAVAILABLE,
        'Could not create the DSH Xixi Bot home directory.',
        { cause: error },
      )
    }

    try {
      const presets = await this.ctx.agentPresets?.list?.()
      if (Array.isArray(presets) && presets.length > 0 && !presets.some(preset => preset?.id === BOT_PRESET_ID)) {
        throw new PersonalBotError(
          ERROR_CODES.BOT_PRESET_UNAVAILABLE,
          'The personal-bot agent preset is not available in this profile.',
        )
      }
    } catch (error) {
      if (error instanceof PersonalBotError) throw error
    }

    let created
    try {
      created = await this._createBotSession(homeDir)
    } catch (error) {
      if (error instanceof PersonalBotError) throw error
      const code = typeof error?.code === 'string' ? error.code : ''
      if (code.startsWith('agent-preset/')) {
        throw new PersonalBotError(
          ERROR_CODES.BOT_PRESET_UNAVAILABLE,
          'The personal-bot agent preset is not available in this profile.',
          { cause: error },
        )
      }
      throw new PersonalBotError(
        ERROR_CODES.INTERNAL,
        'Could not create the DSH Xixi Bot session.',
        { cause: error },
      )
    }

    const profile = {
      id: BOT_ID,
      name: BOT_NAME,
      avatarKey: BOT_AVATAR_KEY,
      presetId: BOT_PRESET_ID,
      sessionId: String(created.sessionId),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    }
    let onboarding
    try {
      onboarding = await this._startOnboarding(String(created.sessionId))
    } catch (error) {
      this._log('warn', `onboarding failed: ${String(error?.message ?? error)}`)
      onboarding = { started: false, sent: false, error: 'onboarding could not be started' }
    }
    // A new registration is only durable once the onboarding turn has really
    // opened: a blank Bot Session stays reusable by generic session creation
    // and must never be reported as ready. An existing record (for example a
    // session-missing repair) is left untouched on failure.
    if (!onboarding.started) return { profile, onboarding, persisted: false }
    try {
      await this.bots.put(BOT_ID, profile)
    } catch (error) {
      throw new PersonalBotError(
        ERROR_CODES.STORAGE_UNAVAILABLE,
        'Could not save the DSH Xixi Bot registration.',
        { cause: error },
      )
    }
    try {
      await this.ctx.sessionController.rename({ sessionId: created.sessionId, title: BOT_SESSION_TITLE })
    } catch (error) {
      this._log('warn', `could not set the DSH Xixi Bot session title: ${String(error?.message ?? error)}`)
    }
    if (typeof existing?.workspaceId === 'string' && existing.workspaceId) {
      await this._retireStaleWorkspace(existing.workspaceId)
    }
    return { profile, onboarding }
  }

  /**
   * Wait for the next `turn/start` of one Session, bounded by `timeoutMs`.
   * @param {string} sessionId
   * @param {number} timeoutMs
   * @returns {{promise: Promise<boolean>, cancel: () => void}}
   */
  _waitForTurnStart(sessionId, timeoutMs) {
    let cancel = () => {}
    const promise = new Promise((resolve) => {
      let settled = false
      let timer
      const waiter = {
        finish(value) {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          const set = this._owner._turnWaiters.get(sessionId)
          if (set !== undefined) {
            set.delete(waiter)
            if (set.size === 0) this._owner._turnWaiters.delete(sessionId)
          }
          resolve(value)
        },
        cancel() { this.finish(false) },
        _owner: this,
      }
      cancel = () => waiter.cancel()
      let set = this._turnWaiters.get(sessionId)
      if (set === undefined) {
        set = new Set()
        this._turnWaiters.set(sessionId, set)
      }
      set.add(waiter)
      timer = setTimeout(() => waiter.finish(false), timeoutMs)
    })
    return { promise, cancel }
  }

  /**
   * Start the one-time onboarding turn on a freshly created Bot Session so
   * the Session is no longer blank and cannot be reused by a generic
   * workspace `session.create`. Resolves once `turn/start` is committed (or
   * the bounded wait expires); it never waits for the model reply.
   * @param {string} sessionId
   * @returns {Promise<{started: boolean, sent: boolean, messageId?: string, skipped?: boolean, error?: string}>}
   */
  async _startOnboarding(sessionId) {
    let events = []
    try {
      const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
      events = snapshot.events
    } catch (error) {
      this._log('warn', `could not inspect the new Bot session before onboarding: ${String(error?.message ?? error)}`)
    }
    const alreadyHasOnboarding = events.some(event => event.type === 'user/message'
      && event.data?.source?.kind === ONBOARDING_SOURCE_KIND)
    const alreadyStarted = events.some(event => event.type === 'turn/start')
    if (alreadyStarted || alreadyHasOnboarding) {
      return { started: alreadyStarted, sent: false, skipped: true }
    }
    const agent = this.ctx.agents?.get?.(sessionId)
    if (!agent) {
      return { started: false, sent: false, error: 'Bot agent is not live' }
    }
    const message = createTextUserMessage({
      source: { kind: ONBOARDING_SOURCE_KIND },
      text: ONBOARDING_MESSAGE_TEXT,
    })
    const waiter = this._waitForTurnStart(sessionId, this.config.onboardingTimeoutMs)
    try {
      agent.followup(message)
    } catch (error) {
      waiter.cancel()
      this._log('warn', `could not queue the onboarding message: ${String(error?.message ?? error)}`)
      return { started: false, sent: false, error: 'the Bot session did not accept the onboarding message' }
    }
    const started = await waiter.promise
    if (started) return { started: true, sent: true, messageId: message.id }
    // The event waiter may have raced with a fast turn; confirm from the
    // durable log (and the live turn boundary) before reporting failure.
    try {
      const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
      if (snapshot.events.some(event => event.type === 'turn/start')) {
        return { started: true, sent: true, messageId: message.id }
      }
    } catch {
      // Fall through to the boundary check.
    }
    try {
      const boundary = this.ctx.agents?.turnBoundaryOf?.(agent.session)
      if (boundary && (boundary.lastTurn > 0 || boundary.openTurnStartSeq !== null)) {
        return { started: true, sent: true, messageId: message.id }
      }
    } catch {
      // Report the timeout below.
    }
    return {
      started: false,
      sent: true,
      messageId: message.id,
      error: 'timed out waiting for the onboarding turn to start',
    }
  }

  /**
   * Create the Bot Session as a hidden Session: DSH keeps `side`-origin
   * Sessions out of the sidebar's workspace list, and a Session that belongs
   * to no workspace has no group header there either. The Session is created
   * directly so its durable origin can be chosen; the Session Controller
   * creates ordinary Sessions only.
   * @param {string} cwd directory the Bot Session owns
   * @returns {Promise<{sessionId: string}>}
   */
  async _createBotSession(cwd) {
    const presets = this.ctx.agentPresets
    if (!presets || typeof presets.mount !== 'function') {
      throw new PersonalBotError(
        ERROR_CODES.BOT_PRESET_UNAVAILABLE,
        'The personal-bot agent preset is not available in this profile.',
      )
    }
    const meta = { cwd: await this._canonicalDirectory(cwd), agentPreset: BOT_PRESET_ID }
    const setup = async (agentCtx) => {
      await presets.mount(agentCtx, BOT_PRESET_ID)
    }
    const create = (sessionId, sessionMeta) => this.ctx.agents.create({
      sessionId,
      agentOptions: this._defaultAgentOptions(),
      meta: sessionMeta,
      setup,
    })

    let sessionId = BOT_SESSION_ID
    if (await this._sessionExists(sessionId)) {
      if (await this._reuseBlankBotSession(sessionId)) return { sessionId }
      sessionId = this._mintedSessionId()
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await create(sessionId, { ...meta, origin: BOT_SESSION_ORIGIN })
        return { sessionId: String(handle.agent.id) }
      } catch (error) {
        // Older DSH rejects the header before mounting the preset. Keep the
        // Bot a top-level caller. Subagents must never gain its privileges.
        if (error?.message === 'session header origin must be "subagent"' && !await this._sessionExists(sessionId)) {
          const legacyId = LEGACY_BOT_PREFIX + randomUUID()
          const handle = await create(legacyId, meta)
          if (String(handle.agent.id) !== legacyId) throw new Error('Unexpected legacy Bot session identity')
          return { sessionId: legacyId }
        }
        // A deterministic named identity that collides with an unrelated
        // session falls back to a minted identity.
        if (attempt === 0 && sessionId === BOT_SESSION_ID && await this._sessionExists(sessionId)) {
          sessionId = this._mintedSessionId()
          continue
        }
        throw error
      }
    }
    throw new PersonalBotError(ERROR_CODES.INTERNAL, 'Could not create the DSH Xixi Bot session.')
  }

  _mintedSessionId() {
    return `session-${randomUUID()}`
  }

  /**
   * A blank hidden Bot Session left behind by an onboarding that never opened
   * is retried, not duplicated. Anything else under the deterministic id is an
   * unrelated Session and gets a minted identity.
   */
  async _reuseBlankBotSession(sessionId) {
    try {
      const records = await this._listSessionRecords()
      const record = records.find(candidate => String(candidate.header.id) === sessionId)
      if (!record || record.header.origin !== BOT_SESSION_ORIGIN) return false
      if (record.header.agentPreset !== BOT_PRESET_ID || this._isArchived(sessionId)) return false
      const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
      if (snapshot.events.some(event => event.type === 'turn/start')) return false
      const found = await this.ctx.sessionController.resolveAgent(sessionId)
      const agent = found && 'error' in found ? null : found?.agent
      return Boolean(agent) && this._effectivePresetForAgent(agent) === BOT_PRESET_ID
    } catch (error) {
      this._log('warn', `could not reuse the blank Bot session: ${String(error?.message ?? error)}`)
      return false
    }
  }

  async _sessionExists(sessionId) {
    const records = await this._listSessionRecords()
    return records.some(record => String(record.header.id) === sessionId)
  }

  async _canonicalDirectory(path) {
    try {
      return await realpath(path)
    } catch {
      return path
    }
  }

  /** Agent options that follow the Host default model, like controller-created Sessions. */
  _defaultAgentOptions() {
    // Read optionally: a context that never injected the service must not
    // throw, because the plugin does not hard-require it.
    const defaults = this.ctx.get('agentDefaultModel')
    if (!defaults || typeof defaults.currentSelection !== 'function') return {}
    return {
      get provider() { return defaults.currentSelection().provider },
      get model() { return defaults.currentSelection().model },
      get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
    }
  }

  // ---------------------------------------------------------------------
  // Keeping the Bot Session out of the workspace list
  // ---------------------------------------------------------------------

  /**
   * Make sure the registered Bot Session is one DSH does not list in the
   * sidebar. A Bot registered before this rule is moved to a hidden Session
   * that inherits its complete history; the listed predecessor is archived and
   * the plugin's workspace registration is removed once it is empty. Progress
   * is recorded in the Bot record before every side effect, so an interrupted
   * run resumes exactly where it stopped. Failures are logged and never change
   * what the Bot reports.
   * @returns {Promise<void>}
   */
  hideRegisteredBot() {
    if (this._hidePromise !== null) return this._hidePromise
    this._hidePromise = (async () => {
      this._hiding = true
      try {
        await this._hideRegisteredBot()
      } catch (error) {
        this._log('warn', `could not hide the Bot session from the workspace list: ${String(error?.message ?? error)}`)
      } finally {
        this._hiding = false
        this._botPredecessorSessionId = null
        this._hidePromise = null
        this._resumePendingNotifications()
      }
    })()
    return this._hidePromise
  }

  async _hideRegisteredBot() {
    if (this._disposed) return
    const profile = this.registeredBot()
    if (!profile) return
    const records = await this._listSessionRecords()
    const record = records.find(candidate => String(candidate.header.id) === profile.sessionId)
    if (!record) return
    if (record.header.origin === 'subagent' || profile.sessionId.startsWith(LEGACY_BOT_PREFIX)) return
    if (this._presetForRecord(record) !== BOT_PRESET_ID) return
    const migration = this._pendingMigration(profile)
    if (record.header.origin === BOT_SESSION_ORIGIN) {
      // A hidden Session is registered: finish a switch that stopped before
      // its last write, then make sure no workspace still accounts the Bot.
      if (migration) await this._completeMigration(profile, migration)
      await this._retireBotWorkspaces(profile.sessionId, profile.migration ?? null)
      return
    }
    if (migration) await this._resumeMigration(profile, migration)
    else await this._beginMigration(profile)
  }

  /** The unfinished move this Bot record describes, when it concerns the registered Session. */
  _pendingMigration(profile) {
    const migration = profile.migration
    if (!migration || migration.state === 'done') return null
    if (migration.from !== profile.sessionId && migration.to !== profile.sessionId) return null
    return migration
  }

  /** One durable Bot record; `workspaceId` is kept until the move completes. */
  _botRecord(profile, { sessionId = profile.sessionId, migration, workspaceId } = {}) {
    const record = {
      id: profile.id,
      name: profile.name,
      avatarKey: profile.avatarKey,
      presetId: profile.presetId,
      sessionId,
      createdAt: profile.createdAt,
    }
    const workspace = workspaceId === undefined ? profile.workspaceId : workspaceId
    if (typeof workspace === 'string' && workspace.length > 0) record.workspaceId = workspace
    if (migration) record.migration = migration
    return record
  }

  async _clearMigration(profile) {
    await this.bots.put(BOT_ID, this._botRecord(profile, { migration: undefined }))
  }

  /**
   * Whether a listed Bot Session may be moved right now. The move must not
   * race a running turn, an active task, or a notification already on its way.
   */
  _canMigrateNow(sessionId) {
    if (this._hasActiveTasks()) return false
    if (this._notifyInFlight.size > 0) return false
    return this._sessionStatus(sessionId) !== 'running'
  }

  async _lastEventSeq(sessionId) {
    const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    const last = snapshot.events.at(-1)?.seq
    return typeof last === 'number' && Number.isSafeInteger(last) ? last : null
  }

  /** Record the intent to move a listed Bot Session, then start the move. */
  async _beginMigration(profile) {
    const sessionId = profile.sessionId
    // An archived Bot is the user's decision; this plugin never revives it.
    if (this._isArchived(sessionId)) return
    if (!this._canMigrateNow(sessionId)) return
    const atSeq = await this._lastEventSeq(sessionId)
    if (atSeq === null) return
    const migration = {
      from: sessionId,
      to: null,
      atSeq,
      state: 'archiving',
      ...(typeof profile.workspaceId === 'string' && profile.workspaceId ? { workspaceId: profile.workspaceId } : {}),
    }
    await this.bots.put(BOT_ID, this._botRecord(profile, { migration }))
    if (this._isArchived(sessionId)) {
      // Archived between the check and the marker: that archive is not ours.
      await this._clearMigration(this.registeredBot() ?? profile)
      return
    }
    await this._resumeMigration(this.registeredBot() ?? { ...profile, migration }, migration)
  }

  /**
   * Drive a recorded move from its current step. The predecessor is archived
   * before it is forked, so it cannot start another turn after the cut; every
   * step re-reads its tail to prove the cut still holds.
   */
  async _resumeMigration(profile, migration) {
    const sessionId = migration.from
    let current = profile
    let step = migration
    if (step.state === 'archiving') {
      if (this._isArchived(sessionId)) {
        // The marker never reached its archive step, so this archive is not ours.
        await this._clearMigration(current)
        return
      }
      if (!this._canMigrateNow(sessionId)) {
        await this._clearMigration(current)
        return
      }
      try {
        // Without `stopActivity` the registry refuses while the session is active.
        await this.ctx.workspaceRegistry.archiveSession(sessionId)
      } catch (error) {
        this._log('info', `the listed Bot session is still active; hiding it will be retried: ${String(error?.message ?? error)}`)
        await this._clearMigration(current)
        return
      }
      step = { ...step, state: 'archived' }
      await this.bots.put(BOT_ID, this._botRecord(current, { migration: step }))
      current = this.registeredBot() ?? { ...current, migration: step }
    } else if (!this._isArchived(sessionId)) {
      // The predecessor was restored after this move archived it: leave it be.
      await this._clearMigration(current)
      return
    }
    if (await this._lastEventSeq(sessionId) !== step.atSeq) {
      await this._rollbackMigration(current, step)
      return
    }
    let hiddenId = step.to
    if (hiddenId === null) {
      const forked = await this.ctx.sessionController.fork({ sessionId, atSeq: step.atSeq, origin: BOT_SESSION_ORIGIN })
      hiddenId = String(forked.sessionId)
      step = { ...step, to: hiddenId, state: 'forked' }
      await this.bots.put(BOT_ID, this._botRecord(current, { migration: step }))
      current = this.registeredBot() ?? { ...current, migration: step }
      if (await this._lastEventSeq(sessionId) !== step.atSeq) {
        await this._rollbackMigration(current, step)
        return
      }
    }
    if (this._isArchived(hiddenId)) {
      await this._rollbackMigration(current, step)
      return
    }
    const found = await this.ctx.sessionController.resolveAgent(hiddenId)
    const agent = found && 'error' in found ? null : found?.agent
    if (!agent || this._effectivePresetForAgent(agent) !== BOT_PRESET_ID) {
      await this._rollbackMigration(current, step)
      throw new Error(`hidden Bot session "${hiddenId}" cannot run the personal-bot preset`)
    }
    this._botPredecessorSessionId = sessionId
    await this._repointTasks(sessionId, hiddenId)
    await this.bots.put(BOT_ID, this._botRecord(current, {
      sessionId: hiddenId,
      workspaceId: null,
      migration: { ...step, state: 'done' },
    }))
    this._log('info', `Bot session "${sessionId}" continues as hidden session "${hiddenId}"`)
    await this._retireBotWorkspaces(hiddenId, { ...step, state: 'done' })
  }

  /** Finish a switch whose registration already names the hidden successor. */
  async _completeMigration(profile, migration) {
    if (this._isArchived(profile.sessionId)) return
    if (!this._isArchived(migration.from)) {
      await this._clearMigration(profile)
      return
    }
    this._botPredecessorSessionId = migration.from
    await this._repointTasks(migration.from, profile.sessionId)
    const done = { ...migration, state: 'done' }
    await this.bots.put(BOT_ID, this._botRecord(profile, { migration: done }))
    this._log('info', `Bot session "${migration.from}" continues as hidden session "${profile.sessionId}"`)
    await this._retireBotWorkspaces(profile.sessionId, done)
  }

  /** Undo a move that could not be completed: the listed Bot stays the Bot. */
  async _rollbackMigration(profile, migration) {
    if (migration.to !== null) {
      try {
        await this.ctx.workspaceRegistry.archiveSession(migration.to, { stopActivity: true })
      } catch (error) {
        this._log('warn', `could not archive the abandoned hidden session: ${String(error?.message ?? error)}`)
      }
    }
    await this._clearMigration(profile)
    try {
      await this.ctx.workspaceRegistry.unarchiveSession(migration.from)
    } catch (error) {
      this._log('warn', `could not restore the listed Bot session: ${String(error?.message ?? error)}`)
    }
  }

  /** Tasks remember which Bot Session owns them; notifications only reach the registered Bot. */
  async _repointTasks(fromId, toId) {
    for (const task of this._allTasks()) {
      if (task.botSessionId !== fromId) continue
      await this.tasks.update(task.taskId, current => (
        current.botSessionId === fromId ? {
          ...current, botSessionId: toId,
          ...(current.messageId && !current.senderSessionId ? { senderSessionId: fromId } : {}),
        } : current
      ))
    }
  }

  /**
   * Remove what a listed Bot Session leaves in the workspace list: the Bot's
   * and its predecessor's workspace membership, and the workspace registration
   * the predecessor belonged to once it accounts no session.
   */
  async _retireBotWorkspaces(botId, migration) {
    const registry = this.ctx.workspaceRegistry
    const predecessorId = migration ? migration.from : null
    for (const workspace of registry.list()) {
      const members = workspace.sessionIds ?? []
      if (members.includes(botId)) await workspace.detachSession(botId)
      if (predecessorId !== null && members.includes(predecessorId)) await workspace.detachSession(predecessorId)
    }
    const workspaceId = migration ? migration.workspaceId : undefined
    if (typeof workspaceId === 'string' && workspaceId.length > 0) {
      const workspace = registry.get(workspaceId)
      if (workspace && (workspace.sessionIds ?? []).length === 0) {
        await registry.delete(workspaceId)
        this._log('info', `removed the empty DSH Xixi Bot workspace registration "${workspaceId}"`)
        return
      }
    }
    // A registration this plugin no longer remembers: its own title and directory.
    const home = await this._canonicalDirectory(botHomeDirectory())
    for (const workspace of registry.list()) {
      if (![BOT_WORKSPACE_TITLE, 'Personal Bot'].includes(workspace.title)) continue
      if ((workspace.sessionIds ?? []).length > 0) continue
      if (await this._canonicalDirectory(workspace.path) !== home) continue
      await registry.delete(workspace.id)
      this._log('info', `removed the empty DSH Xixi Bot workspace registration "${String(workspace.id)}"`)
    }
  }

  async _retireStaleWorkspace(workspaceId) {
    try {
      const workspace = this.ctx.workspaceRegistry.get(workspaceId)
      if (workspace && (workspace.sessionIds ?? []).length === 0) {
        await this.ctx.workspaceRegistry.delete(workspaceId)
        this._log('info', `removed the empty DSH Xixi Bot workspace registration "${workspaceId}"`)
      }
    } catch (error) {
      this._log('warn', `could not remove the stale DSH Xixi Bot workspace: ${String(error?.message ?? error)}`)
    }
  }

  _hasActiveTasks() {
    try {
      for (const entry of this.tasks.entries()) {
        if (ACTIVE_TASK_SET.has(entry[1]?.state)) return true
      }
    } catch {
      return true
    }
    return false
  }

  /** Whether a task belongs to the registered Bot, including a Session it is moving from or to. */
  _taskNamesBot(profile, task) {
    if (task.botSessionId === profile.sessionId) return true
    if (task.botSessionId === this._botPredecessorSessionId) return true
    const migration = profile.migration
    return Boolean(migration) && (task.botSessionId === migration.from || task.botSessionId === migration.to)
  }

  _resumePendingNotifications() {
    try {
      for (const task of this._allTasks()) {
        if (isTerminalState(task.state) && task.notificationStatus === 'pending') this._scheduleNotification(task.taskId)
      }
    } catch {
      // The next startup retries pending notifications.
    }
  }

  // ---------------------------------------------------------------------
  // Tool operations
  // ---------------------------------------------------------------------

  async workspaces(callerAgent) {
    this._assertRegisteredCaller(callerAgent)
    let all
    try {
      all = this.ctx.workspaceRegistry.list()
    } catch (error) {
      throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, 'workspaces are unavailable', { cause: error })
    }
    const rows = all
      .filter(workspace => workspaceAllowed(this.config.allowedWorkspaceIds, String(workspace.id)))
      .map(workspace => ({
        id: String(workspace.id),
        title: workspace.title,
        path: workspace.path,
        sessionCount: Array.isArray(workspace.sessionIds) ? workspace.sessionIds.length : 0,
      }))
      .sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path) || a.id.localeCompare(b.id))
    const total = rows.length
    const limit = this.config.maxWorkspaces
    return { workspaces: rows.slice(0, limit), total, truncated: total > limit }
  }

  async sessions(callerAgent, filter = {}) {
    const caller = this._assertRegisteredCaller(callerAgent)
    if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
      throw invalidArgument('options must be an object')
    }
    const workspaceId = optionalString(filter.workspace_id, 'workspace_id')
    const query = optionalString(filter.query, 'query')
    if (query !== undefined && query.length > 4000) {
      throw new PersonalBotError(ERROR_CODES.LIMIT_EXCEEDED, 'query must be at most 4000 characters')
    }
    const status = optionalString(filter.status, 'status')
    if (status !== undefined && !['running', 'idle', 'cold'].includes(status)) {
      throw invalidArgument('status must be one of running, idle, cold')
    }
    const limit = boundedInteger(filter.limit, 'limit', 1, this.config.maxSessions, 20)

    if (workspaceId !== undefined) {
      let workspace
      try {
        workspace = this.ctx.workspaceRegistry.get(workspaceId)
      } catch {
        workspace = undefined
      }
      if (!workspace || !workspaceAllowed(this.config.allowedWorkspaceIds, workspaceId)) {
        throw new PersonalBotError(ERROR_CODES.TARGET_UNAVAILABLE, 'target workspace is not available')
      }
    }

    const records = await this._listSessionRecords()
    const { map: workspaceBySession } = this._workspaceBySession()
    const registeredBotId = this.registeredBot()?.sessionId ?? null
    const candidates = []
    for (const record of records) {
      const id = String(record.header.id)
      if (id === caller.sessionId) continue
      if (registeredBotId !== null && id === registeredBotId) continue
      if (this._isArchived(id)) continue
      if (!isOrdinaryHeader(record.header)) continue
      if (!allowsValue(this.config.allowedTargetSessionIds, id)) continue
      const preset = this._presetForRecord(record)
      if (preset === BOT_PRESET_ID) continue
      const workspace = workspaceBySession.get(id) ?? null
      if (workspaceId !== undefined) {
        if (!workspace || String(workspace.id) !== workspaceId) continue
      } else if (!workspaceAllowed(this.config.allowedWorkspaceIds, workspace ? String(workspace.id) : null)) {
        continue
      }
      candidates.push({ record, id, workspace, preset })
    }

    const titles = await this._titleMap(candidates.map(candidate => candidate.id))
    const rows = []
    const needle = query !== undefined && query.trim().length > 0 ? query.trim().toLowerCase() : null
    for (const candidate of candidates) {
      const { record, id, workspace } = candidate
      const title = titles.get(id)
      const titleText = title?.title ?? '(untitled)'
      const path = record.header.cwd ?? null
      if (needle !== null) {
        const haystack = `${titleText}\n${path ?? ''}`.toLowerCase()
        if (!haystack.includes(needle)) continue
      }
      const sessionStatus = this._sessionStatus(id)
      if (status !== undefined && sessionStatus !== status) continue
      const createdAt = typeof record.header.createdAt === 'number' ? record.header.createdAt : 0
      const lastActivityAt = Math.max(createdAt, title?.updatedAt ?? 0, this._lastPromptAt(id))
      rows.push({
        sessionId: id,
        title: titleText,
        workspaceId: workspace ? String(workspace.id) : null,
        workspaceTitle: workspace?.title ?? null,
        status: sessionStatus,
        lastActivityAt: iso(lastActivityAt),
        path,
      })
    }
    rows.sort((a, b) => {
      const right = a.lastActivityAt ?? ''
      const left = b.lastActivityAt ?? ''
      return right < left ? 1 : right > left ? -1 : a.sessionId.localeCompare(b.sessionId)
    })
    const total = rows.length
    return { sessions: rows.slice(0, limit), total, truncated: total > limit }
  }

  async _resolveTarget(callerAgent, sessionId) {
    const caller = this._assertRegisteredCaller(callerAgent)
    const records = await this._listSessionRecords()
    const record = records.find(candidate => String(candidate.header.id) === sessionId)
    const unavailable = () => new PersonalBotError(
      ERROR_CODES.TARGET_UNAVAILABLE,
      TARGET_ERROR_MESSAGES[ERROR_CODES.TARGET_UNAVAILABLE],
    )
    if (!record) throw unavailable()
    const presetId = this._presetForRecord(record)
    const { map: workspaceBySession } = this._workspaceBySession()
    const workspace = workspaceBySession.get(sessionId) ?? null
    const assessment = assessTargetEligibility({
      callerSessionId: caller.sessionId,
      registeredBotSessionId: this.registeredBot()?.sessionId ?? null,
      target: {
        sessionId,
        origin: record.header.origin ?? null,
        presetId,
        archived: this._isArchived(sessionId),
        exists: true,
        workspaceId: workspace ? String(workspace.id) : null,
      },
      allowedWorkspaceIds: this.config.allowedWorkspaceIds,
      allowedTargetSessionIds: this.config.allowedTargetSessionIds,
    })
    if (!assessment.ok) {
      throw new PersonalBotError(
        assessment.code,
        TARGET_ERROR_MESSAGES[assessment.code] ?? TARGET_ERROR_MESSAGES[ERROR_CODES.TARGET_UNAVAILABLE],
      )
    }
    return { record, header: record.header, workspaceId: workspace ? String(workspace.id) : null, presetId }
  }

  async readSession(callerAgent, sessionId, options = {}) {
    this._assertRegisteredCaller(callerAgent)
    requiredString(sessionId, 'session_id')
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw invalidArgument('options must be an object')
    }
    const query = optionalString(options.query, 'query')
    if (query !== undefined && query.length > 4000) {
      throw new PersonalBotError(ERROR_CODES.LIMIT_EXCEEDED, 'query must be at most 4000 characters')
    }
    const tail = boundedInteger(options.tail, 'tail', 1, this.config.maxReadTail, 10)
    const limit = boundedInteger(options.limit, 'limit', 1, this.config.maxReadMatches, 5)

    await this._resolveTarget(callerAgent, sessionId)
    const titles = await this._titleMap([sessionId])
    let snapshot
    try {
      snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    } catch (error) {
      if (typeof error?.code === 'string' && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new PersonalBotError(ERROR_CODES.TARGET_UNAVAILABLE, TARGET_ERROR_MESSAGES[ERROR_CODES.TARGET_UNAVAILABLE])
      }
      throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, 'target session data is unavailable', { cause: error })
    }
    const title = titles.get(sessionId)?.title ?? null
    return buildReadResult({
      sessionId,
      title,
      events: snapshot.events,
      query,
      tail,
      limit,
      maxReadChars: this.config.limits.maxReadChars,
    })
  }

  async sendTask(callerAgent, sessionId, message) {
    const caller = this._assertRegisteredCaller(callerAgent)
    requiredString(sessionId, 'session_id')
    if (typeof message !== 'string') throw invalidArgument('message must be a string')
    if (message.trim().length === 0) throw invalidArgument('message must contain non-whitespace text')
    if (message.length > this.config.limits.maxMessageChars) {
      throw new PersonalBotError(
        ERROR_CODES.PAYLOAD_TOO_LARGE,
        `message must be at most ${this.config.limits.maxMessageChars} characters`,
      )
    }

    const target = await this._resolveTarget(callerAgent, sessionId)
    const now = Date.now()
    const tasks = this._allTasks()
    const admission = sendAdmissionError({
      tasks,
      botSessionId: caller.sessionId,
      targetSessionId: sessionId,
      limits: this.config.limits,
      now,
    })
    if (admission !== null) {
      throw new PersonalBotError(
        admission,
        admission === ERROR_CODES.QUEUE_FULL
          ? `the target already has ${this.config.limits.maxQueuedPerTarget} queued tasks`
          : `the DSH Xixi Bot send limit of ${this.config.limits.maxSendsPerHour} per hour was reached`,
      )
    }

    const taskId = `pbt-${randomUUID()}`
    const sequence = (this._taskSequence += 1)
    const record = newTaskRecord({
      taskId,
      botSessionId: caller.sessionId,
      targetSessionId: sessionId,
      instruction: message,
      now,
      sequence,
    })
    try {
      await this.tasks.put(taskId, record)
    } catch (error) {
      throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, 'the task could not be saved', { cause: error })
    }

    try {
      await this.pump()
    } catch (error) {
      this._log('warn', `task scheduling failed: ${String(error?.message ?? error)}`)
    }
    const latest = this.tasks.get(taskId) ?? record
    return {
      taskId,
      state: latest.state,
      targetSessionId: sessionId,
      targetTitle: (await this._titleMap([sessionId])).get(sessionId)?.title ?? null,
      queued: latest.state === 'queued',
      ...(latest.failureReason ? { failureReason: latest.failureReason } : {}),
    }
  }

  async listTasks(callerAgent, filter = {}) {
    const caller = this._assertRegisteredCaller(callerAgent)
    if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
      throw invalidArgument('options must be an object')
    }
    const sessionId = optionalString(filter.session_id, 'session_id')
    const state = optionalString(filter.state, 'state')
    if (state !== undefined && state !== 'active' && state !== 'terminal' && !TASK_STATES.includes(state)) {
      throw invalidArgument('state must be active, terminal, or a task state')
    }
    const limit = boundedInteger(filter.limit, 'limit', 1, this.config.maxTasks, 20)
    const rows = this._allTasks()
      .filter(task => task.botSessionId === caller.sessionId)
      .filter(task => sessionId === undefined || task.targetSessionId === sessionId)
      .filter(task => taskStateMatches(task.state, state))
      .sort((a, b) => (b.sequence ?? 0) - (a.sequence ?? 0) || b.createdAt - a.createdAt || b.taskId.localeCompare(a.taskId))
    const total = rows.length
    const tasks = rows.slice(0, limit).map(task => ({
      taskId: task.taskId,
      targetSessionId: task.targetSessionId,
      state: task.state,
      createdAt: iso(task.createdAt),
      updatedAt: iso(task.updatedAt),
      terminalAt: iso(task.terminalAt),
      resultReadable: typeof task.resultText === 'string' && task.resultText.length > 0,
      resultEmpty: task.resultEmpty === true,
    }))
    return { tasks, total, truncated: total > limit }
  }

  async getTask(callerAgent, taskId) {
    const caller = this._assertRegisteredCaller(callerAgent)
    requiredString(taskId, 'task_id')
    let task
    try {
      task = this.tasks.get(taskId) ?? null
    } catch (error) {
      throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, 'task data is unavailable', { cause: error })
    }
    if (!task || task.botSessionId !== caller.sessionId) {
      throw new PersonalBotError(ERROR_CODES.TASK_NOT_FOUND, TARGET_ERROR_MESSAGES[ERROR_CODES.TASK_NOT_FOUND])
    }
    const half = Math.max(500, Math.floor(this.config.limits.maxReadChars / 2))
    const instruction = truncateText(task.instruction ?? '', half)
    const result = truncateText(task.resultText ?? '', half)
    return {
      taskId: task.taskId,
      targetSessionId: task.targetSessionId,
      state: task.state,
      instruction: instruction.text,
      instructionTruncated: instruction.truncated,
      resultText: result.text.length > 0 ? result.text : null,
      resultTruncated: task.resultTruncated === true || result.truncated,
      resultEmpty: task.resultEmpty,
      failureReason: task.failureReason,
      turnEndKind: task.turnEndKind,
      timeline: task.timeline,
      messageId: task.messageId,
      turn: task.turn,
      createdAt: iso(task.createdAt),
      updatedAt: iso(task.updatedAt),
      deliveredAt: iso(task.deliveredAt),
      runningAt: iso(task.runningAt),
      terminalAt: iso(task.terminalAt),
      notificationStatus: task.notificationStatus,
    }
  }

  // ---------------------------------------------------------------------
  // Task persistence, scheduling, delivery
  // ---------------------------------------------------------------------

  async _withTargetLock(targetId, operation) {
    const previous = this._targetChains.get(targetId) ?? Promise.resolve()
    let release
    const gate = new Promise(resolve => { release = resolve })
    const tail = previous.then(() => gate)
    this._targetChains.set(targetId, tail)
    await previous.catch(() => {})
    try {
      return await operation()
    } finally {
      release()
      if (this._targetChains.get(targetId) === tail) this._targetChains.delete(targetId)
    }
  }

  async pump() {
    if (this._pumpPromise !== null) {
      this._pumpRequested = true
      return this._pumpPromise
    }
    this._pumpPromise = (async () => {
      try {
        do {
          this._pumpRequested = false
          await this._pumpOnce()
        } while (this._pumpRequested)
      } finally {
        this._pumpPromise = null
      }
    })()
    return this._pumpPromise
  }

  async _pumpOnce() {
    const initial = this._allTasks()
    const targets = [...new Set(initial.filter(task => task.state === 'queued').map(task => task.targetSessionId))]
    for (const targetId of targets) {
      if (this._disposed) return
      const all = this._allTasks()
      if (countInFlightTasks(all) >= this.config.limits.maxActiveTasks) break
      if (activeTaskForTarget(all, targetId)) continue
      if (!nextQueuedTask(all, targetId)) continue
      const live = this.ctx.agents?.get?.(targetId)
      if (live && live.status === 'running') continue
      await this._withTargetLock(targetId, async () => {
        const latest = this._allTasks()
        if (countInFlightTasks(latest) >= this.config.limits.maxActiveTasks) return
        if (activeTaskForTarget(latest, targetId)) return
        const task = nextQueuedTask(latest, targetId)
        if (!task) return
        await this._dispatchTask(task.taskId)
      })
    }
  }

  async _dispatchTask(taskId) {
    const before = this.tasks.get(taskId)
    if (!before || before.state !== 'queued') return
    // A queue can survive a restart and a change in the allowed targets.
    // Inspect cold sessions without waking agents outside the current scope.
    let record = this.ctx.agents?.get?.(before.targetSessionId)?.session
    if (!record) {
      try {
        record = (await boundedHostCall(this._listSessionRecords())).find(row => String(row.header.id) === before.targetSessionId)
      } catch {
        // Leave the task queued for reconciliation, without stalling other targets.
        return
      }
    }
    if (this._disposed) return
    const now = Date.now()
    let task
    try {
      task = await this.tasks.update(taskId, current => {
        if (current.state !== 'queued') return current
        return transitionTask(current, 'dispatching', { at: now, patch: { dispatchingAt: now } })
      })
    } catch (error) {
      this._log('warn', `could not mark task dispatching: ${String(error?.message ?? error)}`)
      return
    }
    if (task.state !== 'dispatching') return
    const targetId = task.targetSessionId
    const eligible = (session, agent) => {
      const profile = this.registeredBot()
      if (!profile || !this._taskNamesBot(profile, task) || !session?.header || String(session.header.id) !== targetId) return false
      if (agent && (String(agent.id) !== targetId || String(session.id) !== targetId)) return false
      const workspace = this._workspaceBySession().map.get(targetId)
      return assessTargetEligibility({
        callerSessionId: task.botSessionId,
        registeredBotSessionId: profile.sessionId,
        target: {
          sessionId: targetId,
          origin: session.header.origin,
          presetId: agent ? this._effectivePresetForAgent(agent) : this._presetForRecord(session),
          archived: this._isArchived(targetId),
          workspaceId: workspace ? String(workspace.id) : null,
        },
        allowedWorkspaceIds: this.config.allowedWorkspaceIds,
        allowedTargetSessionIds: this.config.allowedTargetSessionIds,
      }).ok
    }
    if (!eligible(record)) return this._failTask(taskId, 'target session is unavailable or no longer allowed')

    let found
    try {
      found = await boundedHostCall(this.ctx.sessionController.resolveAgent(targetId))
    } catch (error) {
      await this._failTask(taskId, this._describeResolveFailure(error))
      return
    }
    if (found && 'error' in found && found.error) {
      await this._failTask(taskId, this._describeResolveFailure(found.error))
      return
    }
    const agent = found?.agent
    if (!agent?.session) {
      await this._failTask(taskId, 'target session is unavailable')
      return
    }
    if (agent.status === 'running') {
      // The target became busy before delivery; leave the task queued.
      await this._requeueTask(taskId)
      return
    }
    const text = `DSH Xixi Bot task ${taskId}:\n${task.instruction}`
    const message = createAgentTextMessage({ senderSessionId: task.botSessionId, text })
    const baselineSeq = agent.session.seq
    let withBaseline
    try {
      withBaseline = await this.tasks.update(taskId, current => {
        if (current.state !== 'dispatching') return current
        return { ...current, baselineSeq, messageId: message.id, senderSessionId: task.botSessionId, updatedAt: Date.now() }
      })
    } catch (error) {
      this._log('warn', `could not record delivery baseline: ${String(error?.message ?? error)}`)
      return
    }
    if (withBaseline.state !== 'dispatching') return
    // No await between this final live check and steer: resolving the agent
    // and recording the baseline can both race a workspace/preset change.
    if (this._disposed) return this._requeueTask(taskId)
    if (!eligible(agent.session, agent)) return this._failTask(taskId, 'target session is unavailable or no longer allowed')
    if (agent.status === 'running') return this._requeueTask(taskId)
    try {
      await boundedHostCall(agent.steer(message))
    } catch {
      // The queue write can succeed even if the host loses its response.
      // Inspect the exact message under the target lock, never steer twice.
      if (this._disposed) return
      await this._recoverInFlight(withBaseline)
      if (isTerminalState(this.tasks.get(taskId)?.state)) {
        this._scheduleNotification(taskId)
        this._pumpRequested = true
      }
      return
    }
    const deliveredAt = Date.now()
    let delivered
    try {
      delivered = await this.tasks.update(taskId, current => {
        if (current.state === 'dispatching') {
          return transitionTask(current, 'delivered', {
            at: deliveredAt,
            patch: { messageId: message.id, deliveredAt, baselineSeq },
          })
        }
        if (current.messageId === null || current.messageId === undefined) {
          return { ...current, messageId: message.id, updatedAt: deliveredAt }
        }
        return current
      })
    } catch (error) {
      this._log('warn', `could not record task delivery receipt: ${String(error?.message ?? error)}`)
      return
    }
    if (delivered.state === 'queued') void this.pump().catch(() => {})
  }

  _describeResolveFailure(error) {
    const code = typeof error?.code === 'string' ? error.code : 'unknown'
    switch (code) {
      case 'session/not-found':
        return 'target session was not found'
      case 'session/agent-busy':
        return 'target session is owned by subagent routing or another writer'
      case 'session/writer-held':
        return 'target session is currently held by another writer'
      default:
        return 'target session is unavailable'
    }
  }

  async _requeueTask(taskId) {
    try {
      await this.tasks.update(taskId, current => {
        if (current.state !== 'dispatching') return current
        return transitionTask(current, 'queued', { at: Date.now(), patch: { dispatchingAt: null } })
      })
    } catch (error) {
      this._log('warn', `could not requeue task: ${String(error?.message ?? error)}`)
    }
  }

  async _failTask(taskId, reason, state = 'failed') {
    let updated
    try {
      updated = await this.tasks.update(taskId, current => {
        if (isTerminalState(current.state)) return current
        return transitionTask(current, state, {
          at: Date.now(),
          patch: {
            failureReason: reason,
            notificationStatus: current.notificationStatus === 'none' ? 'pending' : current.notificationStatus,
          },
        })
      })
    } catch (error) {
      this._log('warn', `could not persist task failure: ${String(error?.message ?? error)}`)
      return
    }
    if (isTerminalState(updated.state)) {
      this._scheduleNotification(taskId)
      void this._maybePrune().catch(() => {})
      void this.pump().catch(() => {})
    }
  }

  // ---------------------------------------------------------------------
  // Target turn observation and completion
  // ---------------------------------------------------------------------

  onSessionEvent(session, event) {
    try {
      if (event?.type === 'todo/write' || event?.type === 'deliverables/presented') {
        const owner = this.registeredBot()?.sessionId
        if (owner && String(session?.id) === owner) {
          this.projects.observe(owner, event)?.catch(() => this._log('warn', 'Could not save project checkpoint'))
          if (event.type === 'deliverables/presented') this.memory.observe(owner, event)
        }
        return
      }
      if (!event || (event.type !== 'turn/start' && event.type !== 'user/message' && event.type !== 'assistant/message' && event.type !== 'turn/end')) return
      const targetId = String(session?.id)
      if (event.type === 'turn/start') {
        const waiters = this._turnWaiters.get(targetId)
        if (waiters !== undefined) {
          for (const waiter of [...waiters]) waiter.finish(true)
        }
      }
      if (targetId === this.registeredBot()?.sessionId) {
        this.projects.observe(targetId, event)?.catch(() => this._log('warn', 'Could not save project checkpoint'))
        this.agenda.observe(targetId, event)?.catch(() => this._log('warn', 'Could not save plan receipt'))
        this.memory.observe(targetId, event)?.catch(() => this._log('warn', 'Could not save recent memory'))
      }
      if (event.type === 'assistant/message' || !this._hasObservableTask(targetId)) return
      const payload = { type: event.type, seq: event.seq, time: event.time, data: event.data }
      void this._withTargetLock(targetId, () => this._handleTurnEvent(targetId, payload))
        .catch(error => this._log('warn', `turn observation failed: ${String(error?.message ?? error)}`))
    } catch (error) {
      this._log('warn', `session event handling failed: ${String(error?.message ?? error)}`)
    }
  }

  _hasObservableTask(targetId) {
    try {
      for (const entry of this.tasks.entries()) {
        const task = entry[1]
        if (task.targetSessionId !== targetId) continue
        if (!IN_FLIGHT_TASK_SET.has(task.state)) continue
        if (typeof task.baselineSeq !== 'number') continue
        return true
      }
    } catch {
      return false
    }
    return false
  }

  _inFlightTaskForTarget(targetId) {
    for (const entry of this.tasks.entries()) {
      const task = entry[1]
      if (task.targetSessionId !== targetId) continue
      if (task.state === 'dispatching' || task.state === 'delivered' || task.state === 'running') return task
    }
    return null
  }

  async _handleTurnEvent(targetId, event) {
    const task = this._inFlightTaskForTarget(targetId)
    if (!task || typeof task.baselineSeq !== 'number') return
    if (event.seq < task.baselineSeq) return

    if (event.type === 'turn/start') return
    if (event.type === 'user/message' && event.data?.id !== task.messageId) return
    const { events } = await boundedHostCall(this.ctx.sessionQuery.readSession(targetId))
    const start = claimedTurn(events, task)
    if (!start) return
    const turn = start.data.turn
    if (event.type === 'turn/end') {
      const boundary = events.find(row => row.seq > start.seq &&
        (row.type === 'turn/start' || row.type === 'turn/end'))
      if (turn === event.data.turn && event.seq > start.seq && (!boundary || boundary.seq === event.seq)) {
        await this._finishTaskFromTurn(task.taskId, start, event.data.reason, events)
      }
      return
    }
    await this.tasks.update(task.taskId, current => {
      if (!isInFlightState(current.state)) return current
      return transitionTask(current, 'running', {
        at: Date.now(), patch: { turn, turnStartSeq: start.seq, runningAt: Date.now() },
      })
    })
  }

  async _finishTaskFromTurn(taskId, start, reason, events, recovering = false) {
    const turn = start.data.turn
    const current = this.tasks.get(taskId)
    if (!current || isTerminalState(current.state)) return
    // Hitting the model's output ceiling does not confirm that the work finished.
    const outcome = turnEndSucceeded(reason) ? 'completed' : reason?.kind === 'max-tokens' ? 'unknown' : 'failed'
    let resultText = ''
    let resultEmpty = true
    let resultTruncated = false
    try {
      const text = lastAssistantTextForTurn(events, turn, start.seq)
      const cut = truncateText(text, this.config.limits.maxResultChars)
      resultText = cut.text
      resultEmpty = text.length === 0
      resultTruncated = cut.truncated
    } catch (error) {
      this._log('warn', `could not read the target turn result: ${String(error?.message ?? error)}`)
    }
    const turnEndKind = describeTurnEnd(reason)
    let updated
    try {
      updated = await this.tasks.update(taskId, latest => {
        if (isTerminalState(latest.state)) return latest
        return transitionTask(latest, outcome, {
          at: Date.now(),
          patch: {
            turn,
            turnStartSeq: start.seq,
            resultText,
            resultEmpty,
            resultTruncated,
            failureReason: outcome === 'completed' ? null : turnEndKind,
            turnEndKind,
            notificationStatus: latest.notificationStatus === 'none' ? 'pending' : latest.notificationStatus,
          },
        })
      })
    } catch (error) {
      this._log('warn', `could not persist task completion: ${String(error?.message ?? error)}`)
      return
    }
    if (!recovering && isTerminalState(updated.state)) {
      this._scheduleNotification(taskId)
      void this._maybePrune().catch(() => {})
      void this.pump().catch(() => {})
    }
  }

  onAgentStatus(payload) {
    try {
      const status = payload?.status
      const agentId = String(payload?.agent?.id ?? '')
      if (!agentId) return
      if (status === 'idle') {
        const tasks = this._allTasks()
        if (queuedTasksForTarget(tasks, agentId).length > 0) {
          void this.pump().catch(() => {})
        }
        if (agentId === this.registeredBot()?.sessionId) void this.hideRegisteredBot()
      }
    } catch {
      // Status observation is best-effort.
    }
  }

  onAgentCreated(payload) {
    try {
      const agentId = String(payload?.agent?.id ?? '')
      if (!agentId) return
      const tasks = this._allTasks()
      if (queuedTasksForTarget(tasks, agentId).length > 0) {
        void this.pump().catch(() => {})
      }
    } catch {
      // Best-effort.
    }
  }

  // ---------------------------------------------------------------------
  // Completion notifications
  // ---------------------------------------------------------------------

  _scheduleNotification(taskId) {
    // While the Bot identity is switching, notifications stay pending and
    // resume once the hidden Session is registered.
    if (this._disposed || this._hiding) return
    void this._notifyTask(taskId).catch(error => {
      this._log('warn', `task notification failed: ${String(error?.message ?? error)}`)
    })
  }

  async _markNotification(taskId, status, patch = {}) {
    try {
      await this.tasks.update(taskId, current => {
        if (patch.notificationMessageId && current.notificationMessageId !== patch.notificationMessageId) return current
        if (current.notificationStatus === status) return current
        if (status === 'failed' && !['pending', 'sending'].includes(current.notificationStatus)) return current
        if (status === 'sent' && current.notificationStatus !== 'sending') return current
        return {
          ...current,
          notificationStatus: status,
          notificationMessageId: patch.notificationMessageId ?? current.notificationMessageId,
          notificationError: patch.notificationError ?? null,
          updatedAt: Date.now(),
        }
      })
    } catch (error) {
      this._log('warn', `could not record notification status: ${String(error?.message ?? error)}`)
    }
  }

  async _notifyTask(taskId) {
    if (this._disposed || this._notifyInFlight.has(taskId)) return
    this._notifyInFlight.add(taskId)
    try {
      let task
      try {
        task = this.tasks.get(taskId) ?? null
      } catch {
        return
      }
      if (!task || !isTerminalState(task.state)) return
      if (task.notificationStatus !== 'pending') return
      const profile = this.registeredBot()
      if (!profile || !this._taskNamesBot(profile, task)) {
        await this._markNotification(taskId, 'failed', { notificationError: 'registered Bot session is unavailable' })
        return
      }
      if (task.targetSessionId === task.botSessionId) {
        await this._markNotification(taskId, 'failed', { notificationError: 'refused to notify the Bot from itself' })
        return
      }
      // Persist the receipt identity before followup so recovery can distinguish
      // a lost acknowledgement from a receipt that never reached the Bot.
      const message = createAgentTextMessage({
        senderSessionId: task.targetSessionId,
        text: formatTaskNotification(task, { maxResultChars: this.config.limits.maxResultChars }),
      })
      const sending = await this.tasks.update(taskId, current => {
        if (current.notificationStatus !== 'pending') return current
        return {
          ...current,
          notificationStatus: 'sending',
          notificationMessageId: message.id,
          notificationAttemptedAt: Date.now(),
          updatedAt: Date.now(),
        }
      })
      if (sending.notificationStatus !== 'sending' || sending.notificationMessageId !== message.id) return

      // The Bot identity may move while this notification is in flight; a move
      // never starts while a notification is, so one re-read is enough.
      const current = this.registeredBot() ?? profile
      if (sending.botSessionId !== current.sessionId) await this._repointTasks(sending.botSessionId, current.sessionId)
      if (this._isArchived(current.sessionId)) {
        if (this._pendingMigration(current)) {
          await this._markNotification(taskId, 'pending')
          return
        }
        await this._markNotification(taskId, 'failed', { notificationError: 'Bot session is archived' })
        return
      }
      let found
      try {
        found = await boundedHostCall(this.ctx.sessionController.resolveAgent(current.sessionId))
      } catch (error) {
        await this._markNotification(taskId, 'failed', {
          notificationError: `Bot session could not be resumed (${typeof error?.code === 'string' ? error.code : 'unknown'})`,
        })
        return
      }
      if (found && 'error' in found && found.error) {
        await this._markNotification(taskId, 'failed', { notificationError: 'Bot session could not be resumed' })
        return
      }
      const agent = found?.agent
      if (!agent) {
        await this._markNotification(taskId, 'failed', { notificationError: 'Bot session is unavailable' })
        return
      }
      if (this._isArchived(current.sessionId)) {
        if (this._pendingMigration(current)) {
          await this._markNotification(taskId, 'pending')
          return
        }
        await this._markNotification(taskId, 'failed', { notificationError: 'Bot session is archived' })
        return
      }
      if (this._disposed) return
      if (agent.id !== current.sessionId || !this.isRegisteredBot(agent)) {
        await this._markNotification(taskId, 'failed', { notificationError: 'The registered Bot session changed' })
        return
      }
      try {
        await boundedHostCall(agent.followup(message))
      } catch {
        // Keep the persisted sending state until we can inspect the queue.
        this._log('warn', 'Task notification acknowledgement missing, checking the Bot inbox')
        return
      }
      await this._markNotification(taskId, 'sent', { notificationMessageId: message.id })
    } finally {
      this._notifyInFlight.delete(taskId)
    }
  }

  // ---------------------------------------------------------------------
  // Startup recovery, pruning
  // ---------------------------------------------------------------------

  async _recoverBotInbox(startup = false) {
    const sessionId = this.registeredBot()?.sessionId
    if (!sessionId || this._hiding || this._disposed) return
    const pending = this._allTasks().filter(task => isTerminalState(task.state)
      && task.notificationStatus === 'sending' && task.botSessionId === sessionId
      && !this._notifyInFlight.has(task.taskId))
    const now = Date.now()
    const runs = this.agenda.pendingRuns()
    const checkPlans = runs.length > 0 && (startup || now >= this._nextPlanCheck
      || runs.some(run => !this._checkedRuns.has(run.messageId)))
    if (!pending.length && !checkPlans) return
    const current = () => !this._disposed && !this._hiding && this.registeredBot()?.sessionId === sessionId
    // Read the Bot log once per pass, even after a restart with many lost acknowledgements.
    let events
    try {
      const snapshot = await boundedHostCall(this.ctx.sessionQuery.readSession(sessionId))
      events = snapshot.events
      if (!Array.isArray(events)) throw new Error('Missing session log')
    } catch {
      this._log('warn', 'Could not inspect the Bot inbox. Will retry without resending.')
      return
    }
    if (!current()) return
    if (pending.length) {
      const evidence = inboxEvidence(events)
      for (const task of pending) {
        if (!current()) return
        const id = task.notificationMessageId
        const proof = id && evidence(id, 'agent-message', task.targetSessionId)
        if (proof === 'unavailable') continue
        const accepted = ['pending', 'recorded', 'claimed'].includes(proof)
        await this._markNotification(task.taskId, accepted ? 'sent' : 'failed', {
          notificationMessageId: id,
          notificationError: accepted ? null : 'Could not confirm delivery of this receipt',
        })
      }
    }
    if (checkPlans && current()) {
      try {
        await this.agenda.recoverRuns(() => events, current)
      } catch {
        // A failed plan write must not keep the rest of the plugin offline.
        this._log('warn', 'Plan receipt repair failed. Will retry on the next check.')
        return
      }
      // A receipt with no evidence may stay uncertain indefinitely. Do not
      // reload a long, dormant conversation every minute for such entries.
      this._checkedRuns = new Set(runs.map(run => run.messageId))
      const recent = runs.some(run => now - run.at < 600_000)
      this._nextPlanCheck = Date.now() + (recent ? 60_000 : 900_000)
    }
  }

  async recover() {
    await this._recoverBotInbox(true)
    for (const task of this._allTasks()) {
      if (this._disposed) return
      if (!isInFlightState(task.state)) continue
      await this._withTargetLock(task.targetSessionId, async () => {
        const latest = this.tasks.get(task.taskId)
        if (latest && isInFlightState(latest.state)) await this._recoverInFlight(latest)
      })
    }
  }

  async _forceTerminal(taskId, state, reason, extraPatch = {}) {
    try {
      await this.tasks.update(taskId, current => {
        if (isTerminalState(current.state)) return current
        return transitionTask(current, state, {
          at: Date.now(),
          patch: {
            failureReason: reason,
            ...extraPatch,
            notificationStatus: current.notificationStatus === 'none' ? 'pending' : current.notificationStatus,
          },
        })
      })
    } catch (error) {
      this._log('warn', `could not recover task state: ${String(error?.message ?? error)}`)
    }
  }

  async _recoverInFlight(task) {
    const targetId = task.targetSessionId
    const baseline = task.baselineSeq
    if (!Number.isInteger(baseline) || (task.state === 'dispatching' && !task.messageId)) {
      await this._forceTerminal(task.taskId, 'unknown', 'the delivery baseline was not recorded; completion is unknown')
      return
    }
    let snapshot
    try {
      snapshot = await boundedHostCall(this.ctx.sessionQuery.readSession(targetId))
    } catch (error) {
      // A busy store on startup is not proof of lost work. The maintenance
      // pass will re-read this exact delivery, without resending the task.
      if (this._disposed || error?.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') return
      await this._forceTerminal(task.taskId, 'unknown', 'the target session no longer exists; completion is unknown')
      return
    }
    if (this._disposed) return
    if (this._isArchived(targetId)) {
      await this._forceTerminal(task.taskId, 'failed', 'the target session was archived after delivery')
      return
    }
    const events = snapshot?.events
    if (!Array.isArray(events)) return
    const first = claimedTurn(events, task)
    if (!first) {
      const proof = inboxEvidence(events)(task.messageId, 'agent-message', task.senderSessionId ?? task.botSessionId, baseline)
      const expired = Date.now() - (task.deliveredAt ?? task.updatedAt) >= 300_000
      if (proof === 'pending' || (proof === 'claimed' && !expired)) {
        // The five-minute timeout is for missing evidence, not queued work.
        if (task.state !== 'delivered') {
          const now = Date.now()
          await this.tasks.update(task.taskId, current => {
            if (current.state !== task.state || current.messageId !== task.messageId) return current
            return transitionTask(current, 'delivered', { at: now,
              patch: { deliveredAt: current.deliveredAt ?? task.dispatchingAt ?? now, turn: null, turnStartSeq: null } })
          }).catch(() => this._log('warn', 'Could not save queue recovery. Will retry on the next check.'))
        }
        return
      }
      if (proof === 'canceled') {
        await this._forceTerminal(task.taskId, 'failed', 'queue-canceled')
        return
      }
      if (task.state === 'dispatching' || task.state === 'running' || expired) {
        await this._forceTerminal(task.taskId, 'unknown', 'No matching message was confirmed. Check the target before retrying.')
      }
      return
    }
    const turn = first.data?.turn
    const boundary = events.find(event => event.seq > first.seq &&
      (event.type === 'turn/end' || event.type === 'turn/start'))
    if (boundary?.type === 'turn/end' && boundary.data?.turn === turn) {
      // Startup and reconciliation arrange notifications after recovery.
      await this._finishTaskFromTurn(task.taskId, first, boundary.data.reason, events, true)
      return
    }
    if (boundary) {
      await this._forceTerminal(task.taskId, 'unknown', 'The task turn ended without a matching completion record.')
      return
    }
    const live = this.ctx.agents?.get?.(targetId)
    if (live && live.status === 'running') {
      try {
        await this.tasks.update(task.taskId, current => {
          if (isTerminalState(current.state)) return current
          if (current.state === 'running' && current.turn === turn) return current
          return transitionTask(current, 'running', {
            at: Date.now(),
            patch: { turn, turnStartSeq: first.seq, runningAt: Date.now() },
          })
        })
      } catch (error) {
        this._log('warn', `could not resume task observation: ${String(error?.message ?? error)}`)
      }
      return
    }
    await this._forceTerminal(
      task.taskId,
      'unknown',
      'the target turn started but did not end, and no live agent can confirm completion',
      { turn, turnStartSeq: first.seq },
    )
  }

  async _maybePrune(force = false) {
    const now = Date.now()
    if (!force && now - this._lastPruneAt < 3_600_000) return
    this._lastPruneAt = now
    let all
    try {
      all = this._allTasks()
    } catch {
      return
    }
    const { remove } = pruneTaskRecords(all, {
      now,
      retentionDays: this.config.retentionDays,
      maxTerminal: this.config.maxRetainedTerminalTasks,
    })
    if (remove.length === 0) return
    try {
      await this.tasks.deleteMany(remove.map(task => task.taskId))
    } catch (error) {
      this._log('warn', `could not prune old tasks: ${String(error?.message ?? error)}`)
    }
  }

  async reconcile() {
    if (this._checking || this._disposed) return
    this._checking = true
    try {
      await this._recoverBotInbox()
      for (const task of this._allTasks()) {
        if (this._disposed) return
        if (isInFlightState(task.state) && Date.now() - task.updatedAt > 60_000) {
          await this._withTargetLock(task.targetSessionId, async () => {
            const latest = this.tasks.get(task.taskId)
            if (!latest || !isInFlightState(latest.state)) return
            await this._recoverInFlight(latest)
          })
        }
        if (this.tasks.get(task.taskId)?.notificationStatus === 'pending') this._scheduleNotification(task.taskId)
      }
      await this.pump()
    } finally {
      this._checking = false
    }
  }

  async importCloudTarget() {
    if (!this.agenda.table || this.agenda.read().cloud !== undefined) return
    try {
      const file = join(botHomeDirectory(), '..', 'cloud.json')
      const target = JSON.parse(await readFile(file, 'utf8'))
      await this.agenda.edit({ action: 'cloud', target })
    } catch (error) {
      if (error.code !== 'ENOENT') this._log('warn', 'Cloud provisioning was skipped')
    }
  }

  async start() {
    // A single-use bootstrap for provisioning without writing to a live DSH database.
    await this.importCloudTarget()
    const tick = () => {
      if (!this._disposed && !this._hiding) void this.agenda.tick(plan => this.deliverPlan(plan))
        .catch(error => this._log('warn', 'Schedule check failed: ' + error.message))
    }
    this._clock ??= setInterval(tick, 15000)
    this._clock.unref?.()
    this._maintenance ??= setInterval(() => {
      void this.reconcile().catch(error => this._log('warn', String(error)))
    }, 30_000)
    this._maintenance.unref?.()
    await this._maybePrune(true)
    await this.hideRegisteredBot()
    tick()
    for (const task of this._allTasks()) {
      if (isTerminalState(task.state) && task.notificationStatus === 'pending') {
        this._scheduleNotification(task.taskId)
      }
    }
    await this.pump()
  }
}

export { publicBot }
