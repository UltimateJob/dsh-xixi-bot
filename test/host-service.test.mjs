import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PersonalBotService } from '../src/host/service.js'
import { newTaskRecord, transitionTask } from '../src/host/tasks.js'

class FakeTable {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial).map(([key, value]) => [key, structuredClone(value)]))
  }

  get(key) {
    return this.map.get(key)
  }

  entries() {
    return this.map.entries()
  }

  async put(key, value) {
    this.map.set(key, structuredClone(value))
  }

  async update(key, fn) {
    const current = this.map.get(key)
    if (current === undefined) throw new Error('missing-key')
    const next = fn(structuredClone(current))
    this.map.set(key, structuredClone(next))
    return structuredClone(next)
  }

  async deleteMany(keys) {
    let removed = 0
    for (const key of keys) if (this.map.delete(key)) removed += 1
    return removed
  }
}

let nextSessionCounter = 0

function createHarness(options = {}) {
  const state = {
    agents: new Map(),
    sessions: new Map(),
    logs: new Map(),
    titles: new Map(),
    workspaces: new Map(),
    archived: [],
    steerCalls: [],
    followups: [],
    resolveCalls: [],
    resolveErrors: new Map(),
    createCalls: [],
    renameCalls: [],
    agentCreateCalls: [],
    forkCalls: [],
    archiveCalls: [],
    unarchiveCalls: [],
    workspaceCreateCalls: [],
    workspaceDeleteCalls: [],
    mountCalls: [],
    resolveGates: new Map(),
    forkAppendsEvent: options.forkAppendsEvent === true,
    service: null,
    simulateOnboardingTurn: options.simulateOnboardingTurn !== false,
  }

  function addWorkspace({ id, title, path, sessionIds = [] }) {
    const workspace = {
      id,
      title,
      path,
      sessionIds,
      async setTitle(next) { workspace.title = next },
      async attachSession(sessionId) {
        if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds.push(sessionId)
      },
      async detachSession(sessionId) {
        workspace.sessionIds = workspace.sessionIds.filter(id => id !== sessionId)
      },
    }
    state.workspaces.set(id, workspace)
    return workspace
  }

  function addSession({
    id,
    title = id,
    path = '/work/project',
    origin,
    parentSession,
    agentPreset = 'standard',
    recordedPreset = null,
    status = 'idle',
    live = true,
    seq = 10,
    createdAt = 1_700_000_000_000,
    archived = false,
    workspaceId,
  }) {
    const header = { id, createdAt, cwd: path, origin, agentPreset }
    if (parentSession !== undefined) header.parentSession = parentSession
    const session = { id, header, seq, recordedPreset }
    const record = { header, live, persisted: true }
    state.sessions.set(id, record)
    if (live) {
      const agent = {
        id,
        session,
        ctx: {},
        status,
        steer(message) { state.steerCalls.push({ sessionId: id, message }) },
        followup(message) {
          state.followups.push({ sessionId: id, message })
          if (state.service && state.simulateOnboardingTurn
            && message?.source?.kind === 'personal-bot/onboarding') {
            queueMicrotask(() => {
              const logs = state.logs.get(id) ?? []
              const firstSeq = (logs.at(-1)?.seq ?? -1) + 1
              const now = Date.now()
              // Mirror the real ordering: the turn opens, then its user
              // message is admitted to the log.
              const event = { type: 'turn/start', seq: firstSeq, time: now, data: { turn: 1 } }
              const userEvent = { type: 'user/message', seq: firstSeq + 1, time: now, data: message }
              state.logs.set(id, [...logs, event, userEvent])
              state.service.onSessionEvent(session, event)
            })
          }
        },
      }
      state.agents.set(id, agent)
    }
    state.titles.set(id, { title, updatedAt: createdAt })
    if (archived) state.archived.push(id)
    if (workspaceId) {
      const workspace = state.workspaces.get(workspaceId)
      if (workspace) workspace.sessionIds.push(id)
    }
    return { agent: state.agents.get(id), session, record, header }
  }

  const defaultModel = {
    currentSelection: () => ({ provider: 'fake-provider', model: 'fake-model', reasoningEffort: 'high' }),
  }

  const ctx = {
    agents: {
      get: id => state.agents.get(id),
      async create(request) {
        state.agentCreateCalls.push(request)
        if (options.agentCreateError) throw options.agentCreateError
        if (state.sessions.has(request.sessionId)) {
          const error = new Error(`session "${request.sessionId}" already exists`)
          error.name = 'SessionAlreadyExistsError'
          throw error
        }
        const added = addSession({
          id: request.sessionId,
          title: 'Untitled',
          path: request.meta?.cwd ?? '/tmp',
          origin: request.meta?.origin,
          agentPreset: request.meta?.agentPreset ?? 'standard',
          recordedPreset: request.meta?.agentPreset ?? null,
          live: true,
        })
        if (typeof request.setup === 'function') await request.setup(added.agent.ctx)
        return {
          agent: added.agent,
          async dispose() { state.agents.delete(added.header.id) },
        }
      },
    },
    // Cordis refuses to read a property the context never injected, so the
    // harness does the same: only `ctx.get` reaches an undeclared service.
    get agentDefaultModel() {
      if (options.noDefaultModel) throw new Error('cannot get property "agentDefaultModel" without inject');
      return defaultModel;
    },
    get: (name) => (name === 'agentDefaultModel' && !options.noDefaultModel ? defaultModel : undefined),
    sessions: { get: id => state.agents.get(id)?.session },
    agentPresets: {
      presetForSession: session => session?.recordedPreset ?? null,
      composedPreset: () => null,
      async list() { return [{ id: 'standard' }, { id: 'personal-bot' }] },
      async mount(_agentCtx, id) {
        state.mountCalls.push(id)
        if (options.mountError) throw options.mountError
        return { id }
      },
    },
    sessionQuery: {
      async listSessions() {
        return [...state.sessions.values()].map(record => ({
          header: structuredClone(record.header),
          live: state.agents.has(record.header.id),
          persisted: true,
        }))
      },
      async readSession(id) {
        if (!state.sessions.has(id)) {
          const error = new Error('not found')
          error.code = 'SESSION_QUERY_SESSION_NOT_FOUND'
          throw error
        }
        return {
          session: structuredClone(state.sessions.get(id).header),
          inheritedEventCount: 0,
          events: structuredClone(state.logs.get(id) ?? []),
        }
      },
      async readTitleSnapshots(ids) {
        return ids.map(id => ({
          sessionId: id,
          status: 'fulfilled',
          value: {
            session: state.sessions.get(id) ? structuredClone(state.sessions.get(id).header) : {},
            ...(state.titles.has(id) ? { title: { title: state.titles.get(id).title, updatedAt: state.titles.get(id).updatedAt } } : {}),
          },
        }))
      },
    },
    sessionController: {
      async resolveAgent(id) {
        state.resolveCalls.push(id)
        const gate = state.resolveGates.get(id)
        if (gate) await gate.promise
        if (state.resolveErrors.has(id)) return { error: state.resolveErrors.get(id) }
        const agent = state.agents.get(id)
        if (!agent) return { error: { code: 'session/not-found' } }
        return { agent }
      },
      async create(request) {
        state.createCalls.push(request)
        if (options.createError) throw options.createError
        nextSessionCounter += 1
        const id = request.sessionId ?? `session-created-${nextSessionCounter}`
        const workspace = state.workspaces.get(request.workspaceId)
        const added = addSession({
          id,
          title: 'Untitled',
          path: workspace?.path ?? '/tmp',
          agentPreset: request.agentPreset ?? 'standard',
          recordedPreset: request.agentPreset ?? null,
          live: true,
          workspaceId: request.workspaceId,
        })
        return { sessionId: added.header.id, ...(request.agentPreset ? { agentPreset: request.agentPreset } : {}) }
      },
      async rename(request) {
        state.renameCalls.push(request)
        state.titles.set(request.sessionId, { title: request.title, updatedAt: Date.now() })
        return { title: request.title, seq: 1 }
      },
      async fork(request) {
        state.forkCalls.push(request)
        if (options.forkError) throw options.forkError
        const source = state.sessions.get(request.sessionId)
        if (!source) throw new Error('session/not-found')
        nextSessionCounter += 1
        const id = `session-fork-${nextSessionCounter}`
        const events = state.logs.get(request.sessionId) ?? []
        const lastSeq = request.atSeq ?? events.at(-1)?.seq ?? -1
        const added = addSession({
          id,
          title: state.titles.get(request.sessionId)?.title ?? 'Untitled',
          path: source.header.cwd,
          origin: request.origin,
          parentSession: request.origin === 'side' ? request.sessionId : undefined,
          agentPreset: source.header.agentPreset,
          recordedPreset: source.header.agentPreset ?? null,
          live: true,
        })
        state.logs.set(id, structuredClone(events.filter(event => event.seq <= lastSeq)))
        if (state.forkAppendsEvent) {
          // The predecessor receives one more event after the cut.
          const next = (events.at(-1)?.seq ?? -1) + 1
          state.logs.set(request.sessionId, [...events, { type: 'user/message', seq: next, time: 9, data: { role: 'user' } }])
        }
        const workspace = [...state.workspaces.values()].find(entry => entry.sessionIds.includes(request.sessionId))
        if (workspace) await workspace.attachSession(id)
        return { sessionId: added.header.id }
      },
    },
    workspaceRegistry: {
      list: () => [...state.workspaces.values()],
      get: id => state.workspaces.get(id),
      archivedSessionIds: state.archived,
      resolveByPath: async (path) => [...state.workspaces.values()].find(workspace => workspace.path === path),
      async create(path, title) {
        state.workspaceCreateCalls.push({ path, title })
        return addWorkspace({ id: `ws-${state.workspaces.size + 1}`, title: title ?? 'Workspace', path })
      },
      async archiveSession(id, archiveOptions = {}) {
        state.archiveCalls.push({ id, options: archiveOptions })
        if (archiveOptions.stopActivity !== true && state.agents.get(id)?.status === 'running') {
          throw new Error(`session "${id}" is active`)
        }
        if (!state.archived.includes(id)) state.archived.push(id)
      },
      async unarchiveSession(id) {
        state.unarchiveCalls.push(id)
        const at = state.archived.indexOf(id)
        if (at >= 0) state.archived.splice(at, 1)
      },
      async delete(id) {
        state.workspaceDeleteCalls.push(id)
        return state.workspaces.delete(id)
      },
    },
    logger: { info() {}, warn() {}, error() {} },
  }

  const initialBots = {}
  if (options.withBot !== false) {
    initialBots.default = {
      id: 'default',
      name: 'DSH Xixi Bot',
      avatarKey: 'personal-bot',
      presetId: 'personal-bot',
      workspaceId: 'ws-bot',
      sessionId: 'bot-session',
      createdAt: '2026-12-15T00:00:00.000Z',
    }
  }
  const bots = new FakeTable(initialBots)
  const tasks = new FakeTable(options.initialTasks ?? {})

  const service = new PersonalBotService({
    ctx,
    rawConfig: options.config,
    bots,
    tasks,
    logger: ctx.logger,
  })
  state.service = service

  if (options.withBot !== false) {
    addWorkspace({ id: 'ws-bot', title: 'DSH Xixi Bot', path: '/tmp/personal-bot-home' })
    addSession({
      id: 'bot-session',
      title: 'DSH Xixi Bot',
      path: '/tmp/personal-bot-home',
      agentPreset: 'personal-bot',
      recordedPreset: 'personal-bot',
      workspaceId: 'ws-bot',
    })
  }

  return { state, ctx, service, bots, tasks, addSession, addWorkspace }
}

async function waitFor(predicate, message = 'condition', timeoutMs = 1000) {
  const started = Date.now()
  for (;;) {
    if (await predicate()) return
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${message}`)
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}

function makeTaskRecord({ id, botSessionId = 'bot-session', targetSessionId = 'target-1', state = 'queued', ...overrides }) {
  const base = newTaskRecord({
    taskId: id,
    botSessionId,
    targetSessionId,
    instruction: `instruction ${id}`,
    now: 1000,
  })
  if (state === 'queued') return { ...base, ...overrides }
  return { ...transitionTask(base, state, { at: 2000 }), ...overrides }
}

test('Host guard: the registered Bot may use every tool, its own tools stay Bot-only', () => {
  const { service, state, addSession } = createHarness()
  const botAgent = state.agents.get('bot-session')
  const target = addSession({ id: 'target-1', workspaceId: 'ws-1', agentPreset: 'standard' }).agent
  const manual = addSession({ id: 'manual-bot', agentPreset: 'personal-bot', recordedPreset: 'personal-bot' }).agent

  for (const name of ['personal_bot_send', 'ask_user_question', 'todo_write', 'bash', 'write', 'cua_run_code']) {
    assert.equal(service.guard({ name, agent: botAgent }), undefined, name)
  }

  assert.equal(service.guard({ name: 'personal_bot_tasks', agent: target }).info.code, 'PERSONAL_BOT_FORBIDDEN')
  assert.equal(service.guard({ name: 'bash', agent: target }), undefined)
  assert.equal(service.guard({ name: 'personal_bot_send', agent: manual }).info.code, 'PERSONAL_BOT_FORBIDDEN')
  assert.equal(service.guard({ name: 'bash', agent: manual }), undefined)
  assert.equal(service.guard({ name: 'personal_bot_send' }).info.code, 'PERSONAL_BOT_FORBIDDEN')

  // Losing the preset makes the old Bot session an ordinary caller: its
  // management tools stay refused and unrelated tools are no longer blocked.
  botAgent.session.recordedPreset = 'standard'
  assert.equal(service.guard({ name: 'personal_bot_send', agent: botAgent }).info.code, 'PERSONAL_BOT_FORBIDDEN')
  assert.equal(service.guard({ name: 'bash', agent: botAgent }), undefined)
  botAgent.session.recordedPreset = 'personal-bot'
  assert.equal(service.guard({ name: 'bash', agent: botAgent }), undefined)
})

test('every service operation refuses non-registered callers', async () => {
  const { service, state, addSession } = createHarness()
  const normal = addSession({ id: 'normal', workspaceId: 'ws-1' }).agent
  const manual = addSession({ id: 'manual', agentPreset: 'personal-bot', recordedPreset: 'personal-bot' }).agent
  const calls = [
    agent => service.workspaces(agent),
    agent => service.sessions(agent, {}),
    agent => service.readSession(agent, 'target-1', {}),
    agent => service.sendTask(agent, 'target-1', 'do it'),
    agent => service.listTasks(agent, {}),
    agent => service.getTask(agent, 'task-1'),
  ]
  for (const agent of [normal, manual, undefined]) {
    for (const call of calls) {
      await assert.rejects(call(agent), error => error.code === 'PERSONAL_BOT_FORBIDDEN')
    }
  }
  assert.equal(state.steerCalls.length, 0)
})

test('sendTask delivers to an idle target and completion notifies the Bot once', async () => {
  const { service, state, tasks, addSession } = createHarness()
  const target = addSession({ id: 'target-1', workspaceId: 'ws-1' })
  state.workspaces.set('ws-1', { id: 'ws-1', title: 'Orders', path: '/work/orders', sessionIds: ['target-1'], async setTitle() {} })
  const botAgent = state.agents.get('bot-session')
  target.agent.steer = message => state.steerCalls.push({ sessionId: 'target-1', message })

  const sent = await service.sendTask(botAgent, 'target-1', 'Fix the failing tests')
  assert.match(sent.taskId, /^pbt-/)
  assert.equal(sent.state, 'delivered')
  assert.equal(sent.queued, false)
  assert.equal(state.steerCalls.length, 1)
  const delivered = state.steerCalls[0].message
  assert.equal(delivered.role, 'user')
  assert.equal(delivered.source.kind, 'agent-message')
  assert.equal(delivered.source.senderSessionId, 'bot-session')
  assert.equal(delivered.content.length, 1)
  assert.equal(delivered.content[0].type, 'text')
  assert.ok(delivered.content[0].text.includes('Fix the failing tests'))

  let task = tasks.get(sent.taskId)
  assert.equal(task.state, 'delivered')
  assert.equal(task.messageId, delivered.id)
  assert.equal(task.baselineSeq, 10)
  assert.equal(task.botSessionId, 'bot-session')

  state.logs.set('target-1', [
    { type: 'turn/start', seq: 11, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 12, data: { id: tasks.get(sent.taskId).messageId } },
    { type: 'assistant/message', seq: 12, time: 2, data: { turn: 1, message: { content: [{ type: 'text', text: 'working on it' }] } } },
    { type: 'assistant/message', seq: 13, time: 3, data: { turn: 1, message: { content: [{ type: 'text', text: 'Fixed and tests pass' }] } } },
    { type: 'turn/end', seq: 14, time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  const targetSession = state.agents.get('target-1').session
  service.onSessionEvent(targetSession, { type: 'turn/start', seq: 11, time: 1, data: { turn: 1 } })
  service.onSessionEvent(targetSession, state.logs.get('target-1')[1])
  await service._withTargetLock('target-1', async () => {})
  task = tasks.get(sent.taskId)
  assert.equal(task.state, 'running')
  assert.equal(task.turn, 1)

  service.onSessionEvent(targetSession, {
    type: 'turn/end',
    seq: 14,
    time: 4,
    data: { turn: 1, reason: { kind: 'completed' } },
  })
  await service._withTargetLock('target-1', async () => {})
  task = tasks.get(sent.taskId)
  assert.equal(task.state, 'completed')
  assert.equal(task.resultText, 'Fixed and tests pass')
  assert.equal(task.resultEmpty, false)
  assert.equal(task.turnEndKind, 'completed')

  await waitFor(() => state.followups.length >= 1, 'Bot notification')
  const notice = state.followups[0]
  assert.equal(notice.sessionId, 'bot-session')
  assert.equal(notice.message.role, 'user')
  assert.equal(notice.message.source.kind, 'agent-message')
  assert.equal(notice.message.source.senderSessionId, 'target-1')
  const text = notice.message.content[0].text
  assert.ok(text.includes(sent.taskId))
  assert.ok(text.includes('Fixed and tests pass'))
  await waitFor(() => tasks.get(sent.taskId).notificationStatus === 'sent', 'notification status')

  await service._notifyTask(sent.taskId)
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(state.followups.length, 1)
})

test('a failed target turn becomes failed and does not claim success', async () => {
  const { service, state, tasks, addSession } = createHarness()
  addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const botAgent = state.agents.get('bot-session')
  const sent = await service.sendTask(botAgent, 'target-1', 'Run the build')
  state.logs.set('target-1', [
    { type: 'turn/start', seq: 11, time: 1, data: { turn: 4 } },
    { type: 'user/message', seq: 12, data: { id: tasks.get(sent.taskId).messageId } },
    { type: 'assistant/message', seq: 12, time: 2, data: { turn: 4, message: { content: [{ type: 'text', text: 'partial output' }] } } },
    { type: 'turn/end', seq: 13, time: 3, data: { turn: 4, reason: { kind: 'error', error: { code: 'UPSTREAM' } } } },
  ])
  const targetSession = state.agents.get('target-1').session
  service.onSessionEvent(targetSession, { type: 'turn/start', seq: 11, time: 1, data: { turn: 4 } })
  service.onSessionEvent(targetSession, state.logs.get('target-1')[1])
  service.onSessionEvent(targetSession, {
    type: 'turn/end',
    seq: 13,
    time: 3,
    data: { turn: 4, reason: { kind: 'error', error: { code: 'UPSTREAM' } } },
  })
  await service._withTargetLock('target-1', async () => {})
  const task = tasks.get(sent.taskId)
  assert.equal(task.state, 'failed')
  assert.equal(task.failureReason, 'error:UPSTREAM')
  assert.equal(task.resultText, 'partial output')
  await waitFor(() => state.followups.length >= 1, 'failure notification')
  assert.equal(state.followups[0].message.source.senderSessionId, 'target-1')
  assert.ok(state.followups[0].message.content[0].text.includes('error:UPSTREAM'))
})

test('a cancelled target turn becomes failed', async () => {
  const { service, state, tasks, addSession } = createHarness()
  addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const botAgent = state.agents.get('bot-session')
  const sent = await service.sendTask(botAgent, 'target-1', 'Long task')
  state.logs.set('target-1', [
    { type: 'turn/start', seq: 11, data: { turn: 1 } },
    { type: 'user/message', seq: 12, data: { id: tasks.get(sent.taskId).messageId } },
  ])
  const targetSession = state.agents.get('target-1').session
  service.onSessionEvent(targetSession, { type: 'turn/start', seq: 11, time: 1, data: { turn: 1 } })
  service.onSessionEvent(targetSession, {
    type: 'turn/end',
    seq: 12,
    time: 2,
    data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
  })
  await service._withTargetLock('target-1', async () => {})
  const task = tasks.get(sent.taskId)
  assert.equal(task.state, 'failed')
  assert.equal(task.failureReason, 'aborted:user')
})

test('a busy target queues tasks FIFO and dispatches them after it becomes idle', async () => {
  const { service, state, tasks, addSession } = createHarness()
  const target = addSession({ id: 'target-1', workspaceId: 'ws-1', status: 'running' })
  const botAgent = state.agents.get('bot-session')

  const first = await service.sendTask(botAgent, 'target-1', 'task A')
  assert.equal(first.state, 'queued')
  const second = await service.sendTask(botAgent, 'target-1', 'task B')
  assert.equal(second.state, 'queued')
  assert.equal(state.steerCalls.length, 0)
  assert.equal(tasks.get(first.taskId).state, 'queued')
  assert.equal(tasks.get(second.taskId).state, 'queued')

  target.agent.status = 'idle'
  service.onAgentStatus({ agent: target.agent, status: 'idle' })
  await waitFor(() => tasks.get(first.taskId).state === 'delivered', 'first dispatch')
  assert.equal(tasks.get(second.taskId).state, 'queued')
  assert.equal(state.steerCalls.length, 1)
  assert.ok(state.steerCalls[0].message.content[0].text.includes('task A'))

  state.logs.set('target-1', [
    { type: 'turn/start', seq: 11, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 12, data: { id: tasks.get(first.taskId).messageId } },
    { type: 'assistant/message', seq: 12, time: 2, data: { turn: 1, message: { content: [{ type: 'text', text: 'A done' }] } } },
    { type: 'turn/end', seq: 13, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  const targetSession = state.agents.get('target-1').session
  service.onSessionEvent(targetSession, { type: 'turn/start', seq: 11, time: 1, data: { turn: 1 } })
  service.onSessionEvent(targetSession, state.logs.get('target-1')[1])
  service.onSessionEvent(targetSession, { type: 'turn/end', seq: 13, time: 3, data: { turn: 1, reason: { kind: 'completed' } } })
  await service._withTargetLock('target-1', async () => {})
  assert.equal(tasks.get(first.taskId).state, 'completed')

  await service.pump()
  assert.equal(tasks.get(second.taskId).state, 'delivered')
  assert.equal(state.steerCalls.length, 2)
  assert.ok(state.steerCalls[1].message.content[0].text.includes('task B'))
})

test('a restored queue rechecks the current scope before waking a target', async () => {
  for (const { config, origin, live } of [
    { config: { allowedTargetSessionIds: ['another-session'] }, live: false },
    { config: { allowedWorkspaceIds: ['another-workspace'] } },
    { origin: 'side', live: false },
    { origin: 'subagent' },
  ]) {
    const { service, state, tasks, addWorkspace, addSession } = createHarness({
      config, initialTasks: { pending: makeTaskRecord({ id: 'pending' }) },
    })
    addWorkspace({ id: 'ws-1', title: 'Project', path: '/work/project' })
    addSession({ id: 'target-1', workspaceId: 'ws-1', origin, live })
    await service.recover()
    await service.pump()
    assert.equal(tasks.get('pending').state, 'failed')
    assert.equal(state.resolveCalls.includes('target-1'), false)
    assert.equal(state.steerCalls.length, 0)
  }
})

test('a queued task loses access if the target moves while the agent is resolving', async () => {
  const { service, state, tasks, addWorkspace, addSession } = createHarness({
    config: { allowedWorkspaceIds: ['ws-1'] },
  })
  const workspace = addWorkspace({ id: 'ws-1', title: 'Project', path: '/work/project' })
  const { agent } = addSession({ id: 'target-1', workspaceId: 'ws-1', status: 'running' })
  const queued = await service.sendTask(state.agents.get('bot-session'), 'target-1', 'Run later')
  assert.equal(queued.state, 'queued')
  const gate = Promise.withResolvers()
  state.resolveGates.set('target-1', gate)
  agent.status = 'idle'
  const pumping = service.pump()
  await waitFor(() => state.resolveCalls.includes('target-1'), 'target resume')
  await workspace.detachSession('target-1')
  gate.resolve()
  await pumping
  assert.equal(tasks.get(queued.taskId).state, 'failed')
  assert.equal(state.steerCalls.length, 0)
})

test('queue-full and hourly send limits reject before creating a task', async () => {
  const { service, state, tasks, addSession } = createHarness({
    config: { limits: { maxQueuedPerTarget: 2, maxSendsPerHour: 60 } },
  })
  addSession({ id: 'target-1', workspaceId: 'ws-1', status: 'running' })
  const botAgent = state.agents.get('bot-session')
  const first = await service.sendTask(botAgent, 'target-1', 'one')
  const second = await service.sendTask(botAgent, 'target-1', 'two')
  assert.equal(first.state, 'queued')
  assert.equal(second.state, 'queued')
  await assert.rejects(
    service.sendTask(botAgent, 'target-1', 'three'),
    error => error.code === 'PERSONAL_BOT_QUEUE_FULL',
  )
  assert.equal([...tasks.entries()].length, 2)

  const rate = createHarness({ config: { limits: { maxSendsPerHour: 2 } } })
  rate.addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const rateBot = rate.state.agents.get('bot-session')
  await rate.service.sendTask(rateBot, 'target-1', 'one')
  await rate.service.sendTask(rateBot, 'target-1', 'two')
  await assert.rejects(
    rate.service.sendTask(rateBot, 'target-1', 'three'),
    error => error.code === 'PERSONAL_BOT_LIMIT_EXCEEDED',
  )
})

test('sendTask rejects self, archived, subagent, side, other Bot sessions, and unknown targets', async () => {
  const { service, state, addSession, addWorkspace } = createHarness()
  addWorkspace({ id: 'ws-1', title: 'W', path: '/work/w' })
  addSession({ id: 'target-archived', workspaceId: 'ws-1', archived: true })
  addSession({ id: 'target-subagent', workspaceId: 'ws-1', origin: 'subagent' })
  addSession({ id: 'target-side', workspaceId: 'ws-1', origin: 'side' })
  addSession({ id: 'target-bot-preset', workspaceId: 'ws-1', agentPreset: 'personal-bot', recordedPreset: 'personal-bot' })
  const botAgent = state.agents.get('bot-session')

  await assert.rejects(service.sendTask(botAgent, 'bot-session', 'x'), error => error.code === 'PERSONAL_BOT_TARGET_SELF')
  await assert.rejects(service.sendTask(botAgent, 'target-archived', 'x'), error => error.code === 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  await assert.rejects(service.sendTask(botAgent, 'target-subagent', 'x'), error => error.code === 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  await assert.rejects(service.sendTask(botAgent, 'target-side', 'x'), error => error.code === 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  await assert.rejects(service.sendTask(botAgent, 'target-bot-preset', 'x'), error => error.code === 'PERSONAL_BOT_TARGET_OPERATOR')
  await assert.rejects(service.sendTask(botAgent, 'target-missing', 'x'), error => error.code === 'PERSONAL_BOT_TARGET_UNAVAILABLE')

  const scoped = createHarness({ config: { allowedWorkspaceIds: ['ws-other'] } })
  scoped.addWorkspace({ id: 'ws-1', title: 'W', path: '/work/w' })
  scoped.addSession({ id: 'target-1', workspaceId: 'ws-1' })
  await assert.rejects(
    scoped.service.sendTask(scoped.state.agents.get('bot-session'), 'target-1', 'x'),
    error => error.code === 'PERSONAL_BOT_TARGET_UNAVAILABLE',
  )
})

test('message size and empty payloads are rejected', async () => {
  const { service, state, addSession } = createHarness({ config: { limits: { maxMessageChars: 10 } } })
  addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const botAgent = state.agents.get('bot-session')
  await assert.rejects(service.sendTask(botAgent, 'target-1', '   '), error => error.code === 'PERSONAL_BOT_INVALID_ARGUMENT')
  await assert.rejects(service.sendTask(botAgent, 'target-1', 'x'.repeat(11)), error => error.code === 'PERSONAL_BOT_PAYLOAD_TOO_LARGE')
  assert.equal(state.steerCalls.length, 0)
})

test('sessions listing excludes Bot, archived, subagents, side, manual preset, and non-ordinary sessions', async () => {
  const { service, state, addSession, addWorkspace } = createHarness()
  addWorkspace({ id: 'ws-1', title: 'Orders', path: '/work/orders' })
  addWorkspace({ id: 'ws-2', title: 'Other', path: '/work/other' })
  addSession({ id: 'target-1', title: 'Order fix', path: '/work/orders', workspaceId: 'ws-1' })
  addSession({ id: 'target-2', title: 'Other thing', path: '/work/other', workspaceId: 'ws-2', status: 'running' })
  addSession({ id: 'cold-1', title: 'Cold one', path: '/work/cold', live: false })
  addSession({ id: 'ungrouped-1', title: 'Ungrouped', path: '/tmp/u' })
  addSession({ id: 'archived-1', title: 'Archived', workspaceId: 'ws-1', archived: true })
  addSession({ id: 'subagent-1', title: 'Sub', workspaceId: 'ws-1', origin: 'subagent' })
  addSession({ id: 'side-1', title: 'Side', workspaceId: 'ws-1', origin: 'side' })
  addSession({ id: 'manual-bot', title: 'Manual', workspaceId: 'ws-1', agentPreset: 'personal-bot', recordedPreset: 'personal-bot' })
  const botAgent = state.agents.get('bot-session')

  const all = await service.sessions(botAgent, {})
  assert.deepEqual(all.sessions.map(row => row.sessionId).sort(), ['cold-1', 'target-1', 'target-2', 'ungrouped-1'])
  assert.equal(all.total, 4)
  assert.equal(all.truncated, false)
  const byId = new Map(all.sessions.map(row => [row.sessionId, row]))
  assert.equal(byId.get('target-1').title, 'Order fix')
  assert.equal(byId.get('target-1').status, 'idle')
  assert.equal(byId.get('target-1').workspaceId, 'ws-1')
  assert.equal(byId.get('target-2').status, 'running')
  assert.equal(byId.get('cold-1').status, 'cold')
  assert.equal(byId.get('ungrouped-1').workspaceId, null)
  for (const excluded of ['bot-session', 'archived-1', 'subagent-1', 'side-1', 'manual-bot']) {
    assert.equal(byId.has(excluded), false, excluded)
  }

  const byQuery = await service.sessions(botAgent, { query: 'order' })
  assert.deepEqual(byQuery.sessions.map(row => row.sessionId).sort(), ['target-1'])
  const byStatus = await service.sessions(botAgent, { status: 'running' })
  assert.deepEqual(byStatus.sessions.map(row => row.sessionId), ['target-2'])
  const byWorkspace = await service.sessions(botAgent, { workspace_id: 'ws-1' })
  assert.deepEqual(byWorkspace.sessions.map(row => row.sessionId), ['target-1'])
  const limited = await service.sessions(botAgent, { limit: 1 })
  assert.equal(limited.sessions.length, 1)
  assert.equal(limited.total, 4)
  assert.equal(limited.truncated, true)
  await assert.rejects(service.sessions(botAgent, { workspace_id: 'ws-nope' }), error => error.code === 'PERSONAL_BOT_TARGET_UNAVAILABLE')
  await assert.rejects(service.sessions(botAgent, { limit: 51 }), error => error.code === 'PERSONAL_BOT_LIMIT_EXCEEDED')
})

test('workspaces listing respects scope and reports truncation metadata', async () => {
  const { service, state } = createHarness({ config: { allowedWorkspaceIds: ['ws-1'] } })
  state.workspaces.set('ws-1', { id: 'ws-1', title: 'Alpha', path: '/a', sessionIds: ['a', 'b'], async setTitle() {} })
  state.workspaces.set('ws-2', { id: 'ws-2', title: 'Beta', path: '/b', sessionIds: [], async setTitle() {} })
  const rows = await service.workspaces(state.agents.get('bot-session'))
  assert.deepEqual(rows.workspaces.map(row => row.id), ['ws-1'])
  assert.equal(rows.workspaces[0].sessionCount, 2)
  assert.equal(rows.total, 1)
  assert.equal(rows.truncated, false)
})

test('readSession returns only bounded visible messages and never wakes the target', async () => {
  const { service, state, addSession } = createHarness()
  addSession({ id: 'target-1', title: 'Target', workspaceId: 'ws-1' })
  state.logs.set('target-1', [
    { type: 'system/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: 'SECRET SYSTEM' }] } },
    { type: 'user/message', seq: 1, time: 2, data: { role: 'user', content: [{ type: 'text', text: 'please fix tests' }] } },
    { type: 'assistant/message', seq: 2, time: 3, data: { turn: 1, step: 0, message: { role: 'assistant', content: [{ type: 'text', text: 'looking now' }] } } },
    { type: 'tool/result', seq: 3, time: 4, data: { message: { role: 'tool', content: [{ type: 'text', text: 'TOOL SECRET' }] } } },
    { type: 'assistant/message', seq: 4, time: 5, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'fixed tests' }] } } },
  ])
  const botAgent = state.agents.get('bot-session')
  const tail = await service.readSession(botAgent, 'target-1', { tail: 2 })
  assert.equal(tail.title, 'Target')
  assert.deepEqual(tail.messages.map(message => [message.role, message.text]), [
    ['assistant', 'looking now'],
    ['assistant', 'fixed tests'],
  ])
  assert.equal(JSON.stringify(tail).includes('SECRET'), false)
  assert.equal(JSON.stringify(tail).includes('please fix'), false)
  const found = await service.readSession(botAgent, 'target-1', { query: 'tests', limit: 2 })
  assert.equal(found.matchCount, 2)
  assert.equal(found.matches.length, 2)
  assert.equal(state.resolveCalls.length, 0)
  assert.equal(state.steerCalls.length, 0)
  await assert.rejects(service.readSession(botAgent, 'bot-session', {}), error => error.code === 'PERSONAL_BOT_TARGET_SELF')
  await assert.rejects(service.readSession(botAgent, 'missing', {}), error => error.code === 'PERSONAL_BOT_TARGET_UNAVAILABLE')
})

test('task listing and task lookup are scoped to the registered Bot', async () => {
  const { service, state, addSession, tasks } = createHarness()
  addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const botAgent = state.agents.get('bot-session')
  const sent = await service.sendTask(botAgent, 'target-1', 'do a thing')
  const active = await service.listTasks(botAgent, {})
  assert.equal(active.tasks.length, 1)
  assert.equal(active.tasks[0].taskId, sent.taskId)
  assert.equal(active.tasks[0].state, 'delivered')
  assert.equal(active.tasks[0].resultReadable, false)
  const terminal = await service.listTasks(botAgent, { state: 'terminal' })
  assert.equal(terminal.tasks.length, 0)
  await assert.rejects(service.listTasks(botAgent, { state: 'bogus' }), error => error.code === 'PERSONAL_BOT_INVALID_ARGUMENT')
  await assert.rejects(service.getTask(botAgent, 'pbt-missing'), error => error.code === 'PERSONAL_BOT_TASK_NOT_FOUND')

  await tasks.put('foreign-task', makeTaskRecord({ id: 'foreign-task', botSessionId: 'someone-else' }))
  await assert.rejects(service.getTask(botAgent, 'foreign-task'), error => error.code === 'PERSONAL_BOT_TASK_NOT_FOUND')

  const detail = await service.getTask(botAgent, sent.taskId)
  assert.equal(detail.instruction, 'do a thing')
  assert.ok(Array.isArray(detail.timeline))
  assert.equal(detail.timeline[0].state, 'queued')
  assert.ok(detail.timeline.some(entry => entry.state === 'delivered'))
})

test('recovery: dispatching becomes unknown, queued stays, delivered recovers from the log', async () => {
  const initialTasks = {
    't-dispatching': makeTaskRecord({ id: 't-dispatching', state: 'dispatching' }),
    't-queued': makeTaskRecord({ id: 't-queued', state: 'queued', createdAt: 500 }),
    't-delivered': makeTaskRecord({ id: 't-delivered', state: 'delivered', baselineSeq: 10, messageId: 'recovered-id' }),
    't-running-open': makeTaskRecord({ id: 't-running-open', state: 'running', baselineSeq: 10, turn: 1 }),
    't-delivered-waiting': makeTaskRecord({ id: 't-delivered-waiting', state: 'delivered', baselineSeq: 10, targetSessionId: 'target-waiting', deliveredAt: Date.now() }),
  }
  const { service, state, tasks, addSession } = createHarness({ initialTasks })
  addSession({ id: 'target-1', workspaceId: 'ws-1' })
  addSession({ id: 'target-waiting', workspaceId: 'ws-1' })
  addSession({ id: 'target-open', workspaceId: 'ws-1' })
  state.logs.set('target-open', [
    { type: 'turn/start', seq: 11, time: 1, data: { turn: 1 } },
  ])
  state.logs.set('target-1', [
    { type: 'turn/start', seq: 11, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 12, data: { id: 'recovered-id' } },
    { type: 'assistant/message', seq: 12, time: 2, data: { turn: 1, message: { content: [{ type: 'text', text: 'recovered answer' }] } } },
    { type: 'turn/end', seq: 13, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ])

  // All recovered tasks belong to target-1 except the waiting one.
  for (const id of ['t-dispatching', 't-queued', 't-delivered']) {
    await tasks.put(id, { ...tasks.get(id), targetSessionId: 'target-1' })
  }
  await tasks.put('t-running-open', { ...tasks.get('t-running-open'), targetSessionId: 'target-open' })
  await service.recover()

  assert.equal(tasks.get('t-dispatching').state, 'unknown')
  assert.equal(tasks.get('t-dispatching').notificationStatus, 'pending')
  assert.equal(tasks.get('t-queued').state, 'queued')
  assert.equal(tasks.get('t-delivered').state, 'completed')
  assert.equal(tasks.get('t-delivered').resultText, 'recovered answer')
  assert.equal(tasks.get('t-delivered').notificationStatus, 'pending')
  // A turn that started but never ended on a cold target cannot be confirmed.
  assert.equal(tasks.get('t-running-open').state, 'unknown')
  assert.equal(tasks.get('t-delivered-waiting').state, 'delivered')
  // Recovery never resends the target instruction.
  assert.equal(state.steerCalls.length, 0)

  await service._notifyTask('t-delivered')
  await waitFor(() => state.followups.length >= 1, 'recovered notification')
  assert.equal(state.followups[0].message.source.senderSessionId, 'target-1')
  assert.ok(state.followups[0].message.content[0].text.includes('t-delivered'))
})

test('ensureBot provisions one fixed Bot, is idempotent, and respects archived/preset states', async () => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-test-'))
  process.env.DSH_HOME = home
  try {
    const harness = createHarness({ withBot: false })
    const { service, state, bots } = harness

    const before = await service.botState()
    assert.equal(before.ok, true)
    assert.equal(before.state, 'none')

    const [first, second] = await Promise.all([service.ensureBot(), service.ensureBot()])
    assert.equal(first.ok, true)
    assert.equal(first.state, 'ready')
    assert.equal(first.created, true)
    assert.equal(second.state, 'ready')
    assert.equal(state.createCalls.length, 0, 'the Session Controller creates ordinary sessions only')
    assert.equal(state.agentCreateCalls.length, 1)
    assert.equal(state.workspaceCreateCalls.length, 0, 'the Bot belongs to no workspace')
    const request = state.agentCreateCalls[0]
    assert.equal(request.sessionId, 'personal-bot-default')
    assert.equal(request.meta.origin, 'side')
    assert.equal(request.meta.agentPreset, 'personal-bot')
    assert.ok(request.meta.cwd.endsWith(join('personal-bot', 'home')))
    assert.equal(request.agentOptions.provider, 'fake-provider')
    assert.equal(request.agentOptions.model, 'fake-model')
    assert.equal(request.agentOptions.reasoningEffort, 'high')
    assert.deepEqual(state.renameCalls.map(call => call.title), ['DSH Xixi Bot'])
    const stored = bots.get('default')
    assert.equal(stored.id, 'default')
    assert.equal(stored.name, 'DSH Xixi Bot')
    assert.equal(stored.avatarKey, 'personal-bot')
    assert.equal(stored.presetId, 'personal-bot')
    assert.equal(stored.sessionId, first.bot.sessionId)
    assert.equal(stored.workspaceId, undefined)
    assert.equal(first.bot.workspaceId, null)
    assert.equal(typeof stored.createdAt, 'string')
    assert.equal([...bots.entries()].length, 1)
    // The hidden Bot is reachable only through its own identity.
    const hidden = state.sessions.get(first.bot.sessionId)
    assert.equal(hidden.header.origin, 'side')
    assert.equal(state.workspaces.size, 0)

    const onboarding = state.followups.filter(entry => entry.message?.source?.kind === 'personal-bot/onboarding')
    assert.equal(onboarding.length, 1)
    assert.equal(onboarding[0].sessionId, first.bot.sessionId)
    assert.equal(onboarding[0].message.role, 'user')
    assert.equal(onboarding[0].message.source.kind, 'personal-bot/onboarding')
    assert.equal(onboarding[0].message.content.length, 1)
    assert.equal(onboarding[0].message.content[0].type, 'text')
    assert.ok(onboarding[0].message.content[0].text.includes('DSH Xixi Bot'))
    assert.ok(onboarding[0].message.content[0].text.includes('汐汐'))
    assert.ok(onboarding[0].message.content[0].text.includes('鲸鱼娘'))
    const botLog = state.logs.get(first.bot.sessionId) ?? []
    assert.equal(botLog.some(event => event.type === 'turn/start'), true)
    const onboardingEvent = botLog.find(event => event.type === 'user/message'
      && event.data?.source?.kind === 'personal-bot/onboarding')
    assert.ok(onboardingEvent)
    assert.equal(onboardingEvent.data.role, 'user')
    assert.equal(onboardingEvent.data.content[0].type, 'text')

    const again = await service.ensureBot()
    assert.equal(again.created, false)
    assert.equal(state.agentCreateCalls.length, 1)
    assert.equal(state.followups.filter(entry => entry.message?.source?.kind === 'personal-bot/onboarding').length, 1)
    assert.equal((await service.botState()).state, 'ready')

    state.archived.push(stored.sessionId)
    assert.equal((await service.botState()).state, 'archived')
    const archived = await service.ensureBot()
    assert.equal(archived.ok, false)
    assert.equal(archived.state, 'archived')
    assert.equal(archived.code, 'PERSONAL_BOT_BOT_ARCHIVED')
    assert.equal(state.agentCreateCalls.length, 1)
    state.archived.length = 0

    const botAgent = state.agents.get(stored.sessionId)
    botAgent.session.recordedPreset = 'standard'
    assert.equal((await service.botState()).state, 'invalid')
    const invalid = await service.ensureBot()
    assert.equal(invalid.ok, false)
    assert.equal(invalid.state, 'invalid')
    assert.equal(invalid.code, 'PERSONAL_BOT_BOT_INVALID')
    assert.equal(state.agentCreateCalls.length, 1)
    botAgent.session.recordedPreset = 'personal-bot'
    assert.equal((await service.botState()).state, 'ready')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})

test('DSH 0.2 retries only the known origin rejection and preserves ordinary sessions and guard identity', async t => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-legacy-test-'))
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })
  const { service, state, ctx, addSession } = createHarness({ withBot: false })
  addSession({ id: 'personal-bot-default', agentPreset: 'standard', live: true })
  const create = ctx.agents.create
  let rejected = 0
  ctx.agents.create = async request => {
    if (request.meta.origin === 'side') {
      rejected += 1
      throw new Error('session header origin must be "subagent"')
    }
    assert.equal(Object.hasOwn(request.meta, 'origin'), false)
    return create(request)
  }
  const created = await service.ensureBot()
  assert.equal(created.state, 'ready')
  assert.equal(rejected, 1)
  const id = created.bot.sessionId
  assert.match(id, /^personal-bot-legacy-/)
  assert.equal(state.sessions.get(id).header.agentPreset, 'personal-bot')
  const agent = state.agents.get(id)
  assert.equal(service.isRegisteredBot(agent), true)
  assert.equal(service.isRegisteredBot(state.agents.get('personal-bot-default')), false)
  ctx.tools = { get: (name, caller) => caller === agent && ['read', 'pwsh', 'web_fetch'].includes(name) ? { name } : undefined }
  assert.deepEqual(service.availableTools(), { files: true, shell: true, web: true, desktop: false })
  assert.equal((await service.ensureBot()).bot.sessionId, id)
  await service.hideRegisteredBot()
  assert.deepEqual(state.archiveCalls, [])
  assert.deepEqual(state.forkCalls, [])
  assert.equal(state.agentCreateCalls.length, 1)
  assert.equal(state.sessions.get('personal-bot-default').header.agentPreset, 'standard')

  const failed = createHarness({ withBot: false, agentCreateError: new Error('disk unavailable') })
  assert.equal((await failed.service.ensureBot()).ok, false)
  assert.equal(failed.state.agentCreateCalls.length, 1)
})

test('a registered session switched to a regular preset is not archived or forked', async () => {
  const { state, service } = createHarness()
  state.logs.set('bot-session', botHistory())
  state.agents.get('bot-session').session.recordedPreset = 'standard'
  await service.hideRegisteredBot()
  assert.deepEqual(state.archiveCalls, [])
  assert.deepEqual(state.forkCalls, [])
})

test('ensureBot recreates only the missing Session and keeps one Bot record', async () => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-test-'))
  process.env.DSH_HOME = home
  try {
    const harness = createHarness({ withBot: false })
    const { service, state, bots } = harness
    // Seed a registered record whose Session no longer exists.
    await bots.put('default', {
      id: 'default',
      name: 'DSH Xixi Bot',
      avatarKey: 'personal-bot',
      presetId: 'personal-bot',
      workspaceId: 'ws-bot',
      sessionId: 'gone-session',
      createdAt: '2026-12-15T00:00:00.000Z',
    })
    harness.addWorkspace({ id: 'ws-bot', title: 'DSH Xixi Bot', path: join(home, 'personal-bot', 'home') })

    const result = await service.ensureBot()
    assert.equal(result.ok, true)
    assert.equal(result.state, 'ready')
    assert.equal(result.created, true)
    assert.equal(state.agentCreateCalls.length, 1)
    const stored = bots.get('default')
    assert.equal(stored.sessionId, 'personal-bot-default')
    assert.equal(stored.createdAt, '2026-12-15T00:00:00.000Z')
    assert.equal([...bots.entries()].length, 1)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})

test('ensureBot waits for the onboarding turn before persisting and returning ready', async () => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-test-'))
  process.env.DSH_HOME = home
  try {
    const harness = createHarness({
      withBot: false,
      simulateOnboardingTurn: false,
      config: { onboardingTimeoutMs: 1000 },
    })
    const { service, state } = harness
    let settled = false
    const pending = service.ensureBot().then(result => {
      settled = true
      return result
    })
    await waitFor(() => state.followups.some(entry => entry.message?.source?.kind === 'personal-bot/onboarding'), 'onboarding message')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(settled, false)
    // The registration is not durable (and botState stays none) until the
    // onboarding turn actually opens.
    assert.equal(harness.bots.get('default'), undefined)
    assert.equal((await service.botState()).state, 'none')
    const sessionId = state.agentCreateCalls[0].sessionId
    const botAgent = state.agents.get(sessionId)
    state.logs.set(sessionId, [{ type: 'turn/start', seq: 4, time: Date.now(), data: { turn: 1 } }])
    state.service.onSessionEvent(botAgent.session, { type: 'turn/start', seq: 4, time: Date.now(), data: { turn: 1 } })
    const result = await pending
    assert.equal(result.ok, true)
    assert.equal(result.state, 'ready')
    assert.equal(settled, true)
    assert.equal(harness.bots.get('default').sessionId, sessionId)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})

test('a failed onboarding start leaves no ready registration and can be retried', async () => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-test-'))
  process.env.DSH_HOME = home
  try {
    const harness = createHarness({
      withBot: false,
      simulateOnboardingTurn: false,
      config: { onboardingTimeoutMs: 100 },
    })
    const { service, state, bots } = harness
    const result = await service.ensureBot()
    assert.equal(result.ok, false)
    assert.equal(result.code, 'PERSONAL_BOT_ONBOARDING_FAILED')
    assert.equal(bots.get('default'), undefined)
    assert.equal((await service.botState()).state, 'none')
    assert.equal(state.agentCreateCalls.length, 1)
    const onboarding = state.followups.filter(entry => entry.message?.source?.kind === 'personal-bot/onboarding')
    assert.equal(onboarding.length, 1)
    assert.equal((state.logs.get(state.agentCreateCalls[0].sessionId) ?? []).some(event => event.type === 'turn/start'), false)

    // Once the agent can start the turn, a retry may provision/send again and
    // finally becomes ready and durable.
    state.simulateOnboardingTurn = true
    const retry = await service.ensureBot()
    assert.equal(retry.ok, true)
    assert.equal(retry.state, 'ready')
    assert.equal(retry.created, true)
    assert.ok(bots.get('default'))
    assert.equal(bots.get('default').sessionId, retry.bot.sessionId)
    assert.equal(retry.bot.sessionId, 'personal-bot-default')
    // The blank hidden session the failed onboarding left behind is retried,
    // not duplicated.
    assert.equal(state.agentCreateCalls.length, 1)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})

test('ensureBot can start onboarding for an existing registered Bot whose first turn never opened', async () => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-test-'))
  process.env.DSH_HOME = home
  try {
    const harness = createHarness({ withBot: true })
    const { service, state, bots } = harness
    assert.equal((await service.botState()).state, 'invalid')
    assert.equal((await service.ensureBot()).ok, true)
    assert.equal(state.agentCreateCalls.length, 0)
    assert.equal((state.followups.filter(entry => entry.message?.source?.kind === 'personal-bot/onboarding')).length, 1)
    assert.equal((state.logs.get('bot-session') ?? []).some(event => event.type === 'turn/start'), true)
    // The onboarding turn is the first history the Bot owns, so it continues in
    // a hidden session and the visible one is retired.
    const hiddenId = bots.get('default').sessionId
    assert.notEqual(hiddenId, 'bot-session')
    assert.equal(state.sessions.get(hiddenId).header.origin, 'side')
    assert.equal(state.sessions.get(hiddenId).header.parentSession, 'bot-session')
    assert.equal(state.forkCalls.length, 1)
    assert.equal(state.archived.includes('bot-session'), true)
    assert.equal((await service.botState()).state, 'ready')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})

function botHistory() {
  return [
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 1, time: 2, data: { role: 'user', content: [{ type: 'text', text: 'hello' }] } },
    { type: 'assistant/message', seq: 2, time: 3, data: { turn: 1, step: 0, message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } } },
    { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

test('a visible Bot session is migrated to a hidden session that keeps its history, and the visible one is archived', async () => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-test-'))
  process.env.DSH_HOME = home
  try {
    const harness = createHarness({
      initialTasks: { 't-old': makeTaskRecord({ id: 't-old', state: 'completed', notificationStatus: 'none' }) },
    })
    const { service, state, bots, tasks } = harness
    const botHome = join(home, 'personal-bot', 'home')
    await mkdir(botHome, { recursive: true })
    state.workspaces.get('ws-bot').path = botHome
    const history = botHistory()
    state.logs.set('bot-session', history)

    await service.hideRegisteredBot()

    assert.equal(state.forkCalls.length, 1)
    assert.deepEqual(state.forkCalls[0], { sessionId: 'bot-session', atSeq: 3, origin: 'side' })
    const hiddenId = bots.get('default').sessionId
    assert.match(hiddenId, /^session-fork-/)
    assert.equal(bots.get('default').workspaceId, undefined)
    assert.equal(bots.get('default').createdAt, '2026-12-15T00:00:00.000Z')
    const hidden = state.sessions.get(hiddenId)
    assert.equal(hidden.header.origin, 'side')
    assert.equal(hidden.header.parentSession, 'bot-session')
    assert.equal(hidden.header.agentPreset, 'personal-bot')
    assert.deepEqual(state.logs.get(hiddenId), history)
    assert.equal(state.archived.includes('bot-session'), true)
    assert.deepEqual(state.archiveCalls, [{ id: 'bot-session', options: {} }])
    assert.equal(bots.get('default').migration.state, 'done')
    assert.equal(bots.get('default').migration.from, 'bot-session')
    assert.equal(bots.get('default').migration.to, hiddenId)
    assert.equal(bots.get('default').migration.atSeq, 3)
    assert.equal(state.workspaces.has('ws-bot'), false)
    assert.deepEqual(state.workspaceDeleteCalls, ['ws-bot'])
    assert.equal(tasks.get('t-old').botSessionId, hiddenId)

    // Only the hidden session is the Bot.
    assert.equal(service.guard({ name: 'personal_bot_send', agent: state.agents.get(hiddenId) }), undefined)
    assert.equal(
      service.guard({ name: 'personal_bot_send', agent: state.agents.get('bot-session') }).info.code,
      'PERSONAL_BOT_FORBIDDEN',
    )
    const listed = await service.sessions(state.agents.get(hiddenId), {})
    assert.equal(listed.sessions.some(row => row.sessionId === 'bot-session'), false)
    assert.equal((await service.botState()).state, 'ready')

    // Re-running changes nothing.
    await service.hideRegisteredBot()
    assert.equal(state.forkCalls.length, 1)
    assert.equal(bots.get('default').sessionId, hiddenId)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})

test('hiding waits while the Bot is running or a task is active, and resumes when the Bot goes idle', async () => {
  const busy = createHarness()
  busy.state.logs.set('bot-session', botHistory())
  const botAgent = busy.state.agents.get('bot-session')
  botAgent.status = 'running'
  await busy.service.hideRegisteredBot()
  assert.equal(busy.state.forkCalls.length, 0)
  assert.equal(busy.bots.get('default').sessionId, 'bot-session')
  botAgent.status = 'idle'
  busy.service.onAgentStatus({ agent: botAgent, status: 'idle' })
  await waitFor(() => busy.state.forkCalls.length === 1, 'fork after the Bot went idle')
  assert.match(busy.bots.get('default').sessionId, /^session-fork-/)

  const tasked = createHarness({
    initialTasks: { 't-active': makeTaskRecord({ id: 't-active', state: 'delivered', baselineSeq: 10 }) },
  })
  tasked.state.logs.set('bot-session', botHistory())
  await tasked.service.hideRegisteredBot()
  assert.equal(tasked.state.forkCalls.length, 0, 'an active task keeps the Bot where it is')
  await tasked.tasks.update('t-active', current => ({ ...current, state: 'completed' }))
  await tasked.service.hideRegisteredBot()
  assert.equal(tasked.state.forkCalls.length, 1)
  assert.match(tasked.bots.get('default').sessionId, /^session-fork-/)
  assert.equal(tasked.tasks.get('t-active').botSessionId, tasked.bots.get('default').sessionId)
})

test('a side conversation the user forked from the Bot is never adopted as the hidden successor', async () => {
  const { service, state, bots, addSession } = createHarness()
  const history = botHistory()
  state.logs.set('bot-session', history)
  addSession({
    id: 'user-side',
    origin: 'side',
    parentSession: 'bot-session',
    agentPreset: 'personal-bot',
    recordedPreset: 'personal-bot',
    path: '/tmp/personal-bot-home',
  })
  state.logs.set('user-side', history.slice(0, 2))

  await service.hideRegisteredBot()

  assert.equal(state.forkCalls.length, 1)
  const hiddenId = bots.get('default').sessionId
  assert.match(hiddenId, /^session-fork-/)
  assert.notEqual(hiddenId, 'user-side')
  assert.equal(state.archived.includes('user-side'), false)
  assert.equal(state.archived.includes('bot-session'), true)
  assert.deepEqual(state.logs.get(hiddenId), history)
})

test('a recorded fork is resumed instead of forking a second successor', async () => {
  const { service, state, bots, addSession } = createHarness()
  const history = botHistory()
  state.logs.set('bot-session', history)
  state.archived.push('bot-session')
  addSession({
    id: 'session-fork-recorded',
    origin: 'side',
    parentSession: 'bot-session',
    agentPreset: 'personal-bot',
    recordedPreset: 'personal-bot',
    path: '/tmp/personal-bot-home',
  })
  state.logs.set('session-fork-recorded', history)
  await bots.put('default', {
    id: 'default',
    name: 'DSH Xixi Bot',
    avatarKey: 'personal-bot',
    presetId: 'personal-bot',
    sessionId: 'bot-session',
    createdAt: '2026-12-15T00:00:00.000Z',
    migration: { from: 'bot-session', to: 'session-fork-recorded', atSeq: 3, state: 'forked' },
  })

  await service.hideRegisteredBot()

  assert.equal(state.forkCalls.length, 0)
  assert.equal(bots.get('default').sessionId, 'session-fork-recorded')
  assert.equal(bots.get('default').migration.state, 'done')
})

test('a switch that stopped before its last write is finished on the next run', async () => {
  const { service, state, bots, tasks, addSession } = createHarness({
    initialTasks: { 't-stale': makeTaskRecord({ id: 't-stale', state: 'completed', notificationStatus: 'none' }) },
  })
  const history = botHistory()
  state.logs.set('bot-session', history)
  state.archived.push('bot-session')
  addSession({
    id: 'session-fork-partial',
    origin: 'side',
    parentSession: 'bot-session',
    agentPreset: 'personal-bot',
    recordedPreset: 'personal-bot',
    path: '/tmp/personal-bot-home',
  })
  state.logs.set('session-fork-partial', history)
  await bots.put('default', {
    id: 'default',
    name: 'DSH Xixi Bot',
    avatarKey: 'personal-bot',
    presetId: 'personal-bot',
    sessionId: 'session-fork-partial',
    createdAt: '2026-12-15T00:00:00.000Z',
    migration: { from: 'bot-session', to: 'session-fork-partial', atSeq: 3, state: 'forked' },
  })

  await service.hideRegisteredBot()

  assert.equal(state.forkCalls.length, 0)
  assert.equal(bots.get('default').sessionId, 'session-fork-partial')
  assert.equal(bots.get('default').migration.state, 'done')
  assert.equal(tasks.get('t-stale').botSessionId, 'session-fork-partial')
  assert.deepEqual(state.workspaces.get('ws-bot').sessionIds, [])
})

test('an archived Bot session is left alone and keeps reporting archived', async () => {
  const { service, state, bots } = createHarness()
  state.logs.set('bot-session', botHistory())
  state.archived.push('bot-session')

  await service.hideRegisteredBot()

  assert.equal(state.forkCalls.length, 0)
  assert.equal(bots.get('default').sessionId, 'bot-session')
  assert.equal(bots.get('default').migration, undefined)
  assert.equal((await service.botState()).state, 'archived')
  const ensured = await service.ensureBot()
  assert.equal(ensured.ok, false)
  assert.equal(ensured.code, 'PERSONAL_BOT_BOT_ARCHIVED')
  assert.equal(state.forkCalls.length, 0)
})

test('a predecessor that advanced after the cut rolls the move back and is retried', async () => {
  const harness = createHarness({ forkAppendsEvent: true })
  const { service, state, bots } = harness
  state.logs.set('bot-session', botHistory())

  await service.hideRegisteredBot()

  // Nothing is registered or archived: the listed Bot stays the Bot.
  assert.equal(bots.get('default').sessionId, 'bot-session')
  assert.equal(bots.get('default').migration, undefined)
  assert.equal(state.archived.includes('bot-session'), false)
  assert.deepEqual(state.unarchiveCalls, ['bot-session'])
  const abandonedId = [...state.sessions.keys()].find(id => id.startsWith('session-fork-'))
  assert.ok(abandonedId)
  assert.equal(state.sessions.get(abandonedId).header.origin, 'side')
  assert.equal(state.archived.includes(abandonedId), true)

  // The next trigger forks the complete history.
  state.forkAppendsEvent = false
  state.logs.set('bot-session', botHistory())
  await service.hideRegisteredBot()
  const hiddenId = bots.get('default').sessionId
  assert.match(hiddenId, /^session-fork-/)
  assert.notEqual(hiddenId, abandonedId)
  assert.deepEqual(state.logs.get(hiddenId), botHistory())
  assert.equal(state.archived.includes('bot-session'), true)
})

test('a notification in flight defers the move until it has been delivered', async () => {
  const { service, state, bots } = createHarness({
    initialTasks: { 't-done': makeTaskRecord({ id: 't-done', state: 'completed', notificationStatus: 'pending' }) },
  })
  state.logs.set('bot-session', botHistory())
  let release
  state.resolveGates.set('bot-session', { promise: new Promise(resolve => { release = resolve }) })

  const notifying = service._notifyTask('t-done')
  await waitFor(() => state.resolveCalls.includes('bot-session'), 'notification resume')
  await service.hideRegisteredBot()
  assert.equal(state.forkCalls.length, 0, 'a notification on its way defers the move')
  assert.equal(bots.get('default').sessionId, 'bot-session')

  release()
  await notifying
  assert.equal(state.followups.at(-1).sessionId, 'bot-session')

  await service.hideRegisteredBot()
  assert.equal(state.forkCalls.length, 1)
  assert.match(bots.get('default').sessionId, /^session-fork-/)
})

test('a failed task re-point keeps the move resumable and the notification pending', async () => {
  const { service, state, bots, tasks } = createHarness({
    initialTasks: { 't-done': makeTaskRecord({ id: 't-done', state: 'completed', notificationStatus: 'pending' }) },
  })
  state.logs.set('bot-session', botHistory())
  const update = tasks.update.bind(tasks)
  let failed = false
  tasks.update = async (key, fn) => {
    if (key === 't-done' && !failed) {
      failed = true
      throw new Error('storage is busy')
    }
    return update(key, fn)
  }

  await service.hideRegisteredBot()

  // The registration still names the archived predecessor; the marker keeps
  // the move resumable and the notification is not failed.
  const hiddenId = bots.get('default').migration.to
  assert.equal(bots.get('default').sessionId, 'bot-session')
  assert.equal(bots.get('default').migration.state, 'forked')
  assert.match(hiddenId, /^session-fork-/)
  assert.equal(tasks.get('t-done').botSessionId, 'bot-session')
  await waitFor(() => tasks.get('t-done').notificationStatus === 'pending', 'notification back to pending')
  assert.equal(state.followups.length, 0)

  await service.hideRegisteredBot()

  assert.equal(state.forkCalls.length, 1)
  assert.equal(bots.get('default').sessionId, hiddenId)
  assert.equal(bots.get('default').migration.state, 'done')
  assert.equal(tasks.get('t-done').botSessionId, hiddenId)
  await waitFor(() => state.followups.some(entry => entry.sessionId === hiddenId), 'notification for the hidden Bot')
  assert.equal(tasks.get('t-done').notificationStatus, 'sent')
})

test('a restored predecessor is not archived again, and an archived successor rolls the move back', async () => {
  const first = createHarness()
  first.state.logs.set('bot-session', botHistory())
  await first.service.hideRegisteredBot()
  assert.equal(first.state.archived.includes('bot-session'), true)
  const archives = first.state.archiveCalls.length
  first.state.archived.splice(first.state.archived.indexOf('bot-session'), 1)
  await first.service.hideRegisteredBot()
  assert.equal(first.state.archiveCalls.length, archives, 'a restored predecessor is left alone')
  assert.equal(first.bots.get('default').migration.state, 'done')

  const second = createHarness()
  const history = botHistory()
  second.state.logs.set('bot-session', history)
  second.state.archived.push('bot-session')
  second.addSession({
    id: 'session-fork-gone',
    origin: 'side',
    parentSession: 'bot-session',
    agentPreset: 'personal-bot',
    recordedPreset: 'personal-bot',
    path: '/tmp/personal-bot-home',
  })
  second.state.logs.set('session-fork-gone', history)
  second.state.archived.push('session-fork-gone')
  await second.bots.put('default', {
    id: 'default',
    name: 'DSH Xixi Bot',
    avatarKey: 'personal-bot',
    presetId: 'personal-bot',
    sessionId: 'bot-session',
    createdAt: '2026-12-15T00:00:00.000Z',
    migration: { from: 'bot-session', to: 'session-fork-gone', atSeq: 3, state: 'forked' },
  })

  await second.service.hideRegisteredBot()

  assert.equal(second.bots.get('default').sessionId, 'bot-session')
  assert.equal(second.bots.get('default').migration, undefined)
  assert.equal(second.state.archived.includes('bot-session'), false)
  assert.equal(second.state.forkCalls.length, 0)
})

test('an unrelated session under the deterministic id gets a minted identity, and a missing preset is reported', async () => {
  const taken = createHarness({ withBot: false })
  taken.addSession({ id: 'personal-bot-default', agentPreset: 'standard', live: false })
  const created = await taken.service.ensureBot()
  assert.equal(created.ok, true)
  assert.match(created.bot.sessionId, /^session-/)
  assert.equal(taken.state.sessions.get(created.bot.sessionId).header.origin, 'side')
  assert.deepEqual(taken.state.mountCalls, ['personal-bot'])

  const broken = createHarness({ withBot: false, mountError: Object.assign(new Error('unknown preset'), { code: 'agent-preset/not-found' }) })
  const failed = await broken.service.ensureBot()
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'PERSONAL_BOT_PRESET_UNAVAILABLE')
  assert.equal(broken.bots.get('default'), undefined)
})

test('a workspace that still accounts other sessions is kept, and a pending notification reaches the hidden Bot', async () => {
  const { service, state, bots, tasks, addSession } = createHarness({
    initialTasks: { 't-done': makeTaskRecord({ id: 't-done', state: 'completed', notificationStatus: 'pending' }) },
  })
  state.logs.set('bot-session', botHistory())
  addSession({ id: 'neighbour', workspaceId: 'ws-bot', path: '/tmp/personal-bot-home' })

  await service.hideRegisteredBot()

  const hiddenId = bots.get('default').sessionId
  assert.equal(state.workspaces.get('ws-bot').sessionIds.includes('bot-session'), false)
  assert.equal(state.workspaces.get('ws-bot').sessionIds.includes(hiddenId), false)
  assert.deepEqual(state.workspaces.get('ws-bot').sessionIds, ['neighbour'])
  assert.equal(state.workspaceDeleteCalls.length, 0)
  await waitFor(() => state.followups.some(entry => entry.sessionId === hiddenId), 'notification for the hidden Bot')
  assert.equal(tasks.get('t-done').notificationStatus, 'sent')
  assert.equal(state.followups.at(-1).message.source.senderSessionId, 'target-1')
})

test('the Bot is created when the Host exposes no default-model service', async () => {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'personal-bot-test-'))
  process.env.DSH_HOME = home
  try {
    const harness = createHarness({ withBot: false, noDefaultModel: true })
    const created = await harness.service.ensureBot()
    assert.equal(created.ok, true)
    assert.deepEqual(harness.state.agentCreateCalls[0].agentOptions, {})
    assert.equal(harness.state.sessions.get(created.bot.sessionId).header.origin, 'side')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})

test('characterStatus lists the registered Bot task results newest first and the host it runs on', async () => {
  const { service, state } = createHarness({
    initialTasks: {
      't-old': makeTaskRecord({ id: 't-old', state: 'completed', resultText: 'older result', terminalAt: 1000 }),
      't-new': makeTaskRecord({ id: 't-new', state: 'failed', resultText: 'newer result', failureReason: 'error', terminalAt: 3000 }),
      't-active': makeTaskRecord({ id: 't-active', state: 'delivered' }),
      't-unknown': makeTaskRecord({ id: 't-unknown', state: 'unknown', resultText: '', resultEmpty: true, terminalAt: 500 }),
      't-other': makeTaskRecord({ id: 't-other', botSessionId: 'other-bot', state: 'completed', resultText: 'not mine' }),
    },
  })
  state.titles.set('target-1', { title: 'Order fix', updatedAt: 1 })

  const status = await service.characterStatus()

  assert.equal(status.ok, true)
  assert.equal(typeof status.host.hostname, 'string')
  assert.equal(status.host.platform, process.platform)
  assert.deepEqual(status.results.map(result => result.taskId), ['t-new', 't-old', 't-unknown'])
  assert.equal(status.results[0].state, 'failed')
  assert.equal(status.results[0].targetTitle, 'Order fix')
  assert.equal(status.results[0].failureReason, 'error')
  assert.deepEqual(status.results[1].resultText, { text: 'older result', truncated: false })
  assert.equal(status.results.every(result => typeof result.terminalAt === 'string'), true)
  // Each result carries what was asked and when it moved through the stages.
  assert.equal(status.results[0].instruction, 'instruction t-new')
  assert.equal(typeof status.results[0].createdAt, 'string')
  assert.equal(status.results[0].deliveredAt, null)
  assert.equal(status.results[0].runningAt, null)

  // Unfinished tasks are listed separately, newest first, and counted.
  // The buckets add up to the total, unconfirmed results included.
  assert.deepEqual(status.counts, { total: 4, active: 1, completed: 1, failed: 1, unknown: 1 })
  assert.equal(status.results[2].state, 'unknown')
  assert.equal(status.results[2].resultText.text, '')
  assert.deepEqual(status.active.map(task => task.taskId), ['t-active'])
  assert.equal(status.active[0].state, 'delivered')
  assert.equal(status.active[0].targetTitle, 'Order fix')
  assert.equal(status.active[0].instruction, 'instruction t-active')
  assert.equal(typeof status.active[0].createdAt, 'string')
  assert.equal(typeof status.active[0].updatedAt, 'string')

  const unregistered = createHarness({ withBot: false })
  const empty = await unregistered.service.characterStatus()
  assert.deepEqual(empty.results, [])
  assert.deepEqual(empty.active, [])
  assert.deepEqual(empty.counts, { total: 0, active: 0, completed: 0, failed: 0, unknown: 0 })
})

test('characterStatus bounds unfinished tasks and still counts all of them', async () => {
  const initialTasks = {}
  for (let index = 0; index < 25; index += 1) {
    const id = `t-${String(index).padStart(2, '0')}`
    initialTasks[id] = makeTaskRecord({ id, state: 'running', createdAt: 1000 + index })
  }
  const { service } = createHarness({ initialTasks })

  const status = await service.characterStatus()

  assert.equal(status.active.length, 20)
  assert.deepEqual(status.active.slice(0, 2).map(task => task.taskId), ['t-24', 't-23'])
  assert.equal(status.counts.active, 25)
  assert.equal(status.counts.total, 25)
  assert.deepEqual(status.results, [])
})

test('restart and live events never credit an unrelated turn, even after a missed receipt', async () => {
  const record = makeTaskRecord({ id: 'one', state: 'delivered', baselineSeq: 10, messageId: 'ours', deliveredAt: Date.now() })
  const { service, state, tasks, addSession } = createHarness({ initialTasks: { one: record } })
  const target = addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const events = [
    { type: 'turn/start', seq: 11, data: { turn: 1 } },
    { type: 'user/message', seq: 12, data: { id: 'another' } },
    { type: 'turn/end', seq: 13, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  state.logs.set('target-1', events)
  for (const event of events) service.onSessionEvent(target.agent.session, event)
  await service._withTargetLock('target-1', async () => {})
  await service.recover()
  assert.equal(tasks.get('one').state, 'delivered')
  await tasks.put('one', { ...record, deliveredAt: 1 })
  await service.reconcile()
  assert.equal(tasks.get('one').state, 'unknown')
  assert.equal(state.steerCalls.length, 0)
})

test('a crash after steer recovers the exact result, including after moving the Bot session', async () => {
  const dispatch = { state: 'dispatching', messageId: 'delivery', baselineSeq: 10, senderSessionId: 'old-bot' }
  for (const invalid of ['wrong sender', 'replacement', 'manual input', null]) {
    const { service, state, tasks, addSession } = createHarness({
      initialTasks: { work: makeTaskRecord({ id: 'work', ...dispatch }) },
    })
    addSession({ id: 'target-1', workspaceId: 'ws-1' })
    const source = { kind: invalid === 'manual input' ? 'user' : 'agent-message',
      senderSessionId: invalid === 'wrong sender' ? 'other' : 'old-bot' }
    state.logs.set('target-1', [
      { type: 'turn/start', seq: 11, data: { turn: 2 } },
      { type: 'user/message', seq: 12, data: { id: 'delivery', source },
        surfaceOp: invalid === 'replacement' ? { op: 'replace' } : 'append' },
      { type: 'assistant/message', seq: 13, data: { turn: 2, message: { content: [{ type: 'text', text: 'verified' }] } } },
      { type: 'turn/end', seq: 14, data: { turn: 2, reason: { kind: 'completed' } } },
    ])
    await service.recover()
    assert.equal(tasks.get('work').state, invalid ? 'unknown' : 'completed')
    assert.equal(tasks.get('work').resultText, invalid ? null : 'verified')
    assert.equal(tasks.get('work').notificationStatus, 'pending')
    assert.equal(state.steerCalls.length, 0)
  }
})

test('receipt identity survives a lost acknowledgement and only the exact target can confirm it', async () => {
  const { service, state, tasks } = createHarness({
    initialTasks: { work: makeTaskRecord({ id: 'work', state: 'completed', notificationStatus: 'pending' }) },
  })
  const followup = Promise.withResolvers()
  const entered = Promise.withResolvers()
  state.agents.get('bot-session').followup = message => { entered.resolve(message); return followup.promise }
  const sending = service._notifyTask('work')
  const message = await entered.promise
  const snapshot = structuredClone(tasks.get('work'))
  assert.equal(snapshot.notificationStatus, 'sending')
  assert.equal(snapshot.notificationMessageId, message.id)
  followup.resolve()
  await sending
  for (const match of ['exact', 'wrong sender', 'unrelated', 'missing']) {
    const reload = createHarness({ initialTasks: { work: snapshot } })
    const data = structuredClone(message)
    if (match === 'wrong sender') data.source.senderSessionId = 'elsewhere'
    if (match === 'unrelated') data.id = 'another'
    reload.state.logs.set('bot-session', match === 'missing' ? [] : [{ type: 'user/message', data }])
    await reload.service.recover()
    await reload.service.reconcile()
    assert.equal(reload.tasks.get('work').notificationStatus, match === 'exact' ? 'sent' : 'failed')
    assert.deepEqual(reload.state.followups, [])
  }
})

test('a stuck lookup releases the dispatch queue and a late resolution cannot deliver', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { service, state, tasks, addSession } = createHarness({ initialTasks: {
    a: makeTaskRecord({ id: 'a' }), b: makeTaskRecord({ id: 'b', targetSessionId: 'target-2' }),
  } })
  const gate = Promise.withResolvers()
  state.resolveGates.set('target-1', gate)
  for (const id of ['target-1', 'target-2']) addSession({ id, workspaceId: 'ws-1' })
  const pump = service.pump()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(tasks.get('a').state, 'dispatching')
  t.mock.timers.tick(15001)
  await pump
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(tasks.get('a').state, 'failed')
  assert.equal(tasks.get('b').state, 'delivered')
  assert.deepEqual(state.steerCalls.map(call => call.sessionId), ['target-2'])
})

test('losing the registered Bot while resuming a receipt prevents late delivery', async () => {
  for (const shutdown of [false, true]) {
    const { service, bots, state } = createHarness({ initialTasks: {
      work: makeTaskRecord({ id: 'work', state: 'completed', notificationStatus: 'pending' }),
    } })
    const gate = Promise.withResolvers()
    state.resolveGates.set('bot-session', gate)
    const sending = service._notifyTask('work')
    await waitFor(() => state.resolveCalls.includes('bot-session'))
    if (shutdown) service.dispose()
    else await bots.put('default', { ...bots.get('default'), sessionId: 'replacement' })
    gate.resolve()
    await sending
    assert.equal(state.followups.length, 0)
  }
})

test('the first event at the saved next offset can start the task, live and after restart', async () => {
  for (const restart of [false, true]) {
    const { state, service, tasks, addSession } = createHarness()
    const target = addSession({ id: 'target-1', workspaceId: 'ws-1', seq: 0 })
    const sent = await service.sendTask(state.agents.get('bot-session'), 'target-1', 'Check example')
    const [{ message }] = state.steerCalls
    const events = [
      { type: 'turn/start', seq: 0, data: { turn: 1 } },
      { type: 'user/message', seq: 1, data: message },
      { type: 'assistant/message', seq: 2, data: { turn: 1, message: { content: [{ type: 'text', text: 'verified' }] } } },
      { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    state.logs.set('target-1', events)
    if (restart) await service.recover()
    else {
      for (const event of events) service.onSessionEvent(target.session, event)
      await service._withTargetLock('target-1', async () => {})
    }
    const finished = tasks.get(sent.taskId)
    assert.equal(finished.state, 'completed')
    assert.equal(finished.turnStartSeq, 0)
    assert.equal(finished.resultText, 'verified')
    assert.equal(state.steerCalls.length, 1)
  }
})

test('a later turn with the same number cannot complete a task whose end event was lost', async () => {
  const { service, state, tasks, addSession } = createHarness({ initialTasks: {
    work: makeTaskRecord({ id: 'work', state: 'delivered', messageId: 'ours', baselineSeq: 3 }),
  } })
  const target = addSession({ id: 'target-1' })
  const events = [
    { type: 'turn/start', seq: 3, data: { turn: 2 } },
    { type: 'user/message', seq: 4, data: { id: 'ours' } },
    { type: 'turn/start', seq: 5, data: { turn: 2 } },
    { type: 'user/message', seq: 6, data: { id: 'unrelated' } },
    { type: 'assistant/message', seq: 7, data: { turn: 2, message: { content: [{ type: 'text', text: 'unrelated' }] } } },
    { type: 'turn/end', seq: 8, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  state.logs.set('target-1', events)
  service.onSessionEvent(target.session, events.at(-1))
  await service._withTargetLock('target-1', async () => {})
  assert.equal(tasks.get('work').state, 'delivered')
  await service.recover()
  assert.equal(tasks.get('work').state, 'unknown')
  assert.equal(tasks.get('work').resultText, null)
})

test('a stalled title lookup cannot hide receipts or block the status route', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { service } = createHarness({ initialTasks: {
    first: makeTaskRecord({ id: 'a', state: 'completed', resultText: 'done' }),
    second: makeTaskRecord({ id: 'b', state: 'delivered' }),
  } })
  let ids
  service.ctx.sessionQuery.readTitleSnapshots = requested => {
    ids = requested
    return new Promise(() => {})
  }
  const reading = service.characterStatus()
  t.mock.timers.tick(1200)
  const { active, results } = await reading
  assert.deepEqual(ids, ['target-1'])
  assert.equal(active[0].targetTitle, null)
  assert.equal(results[0].targetTitle, null)
  assert.equal(results[0].resultText.text, 'done')
})

test('notices are profile-scoped, content-free and not authorization handles', async () => {
  const { service } = createHarness({
    initialTasks: {
      mine: makeTaskRecord({ id: 'private-task', state: 'failed', resultText: 'private-result' }),
      other: makeTaskRecord({ id: 'private-other', botSessionId: 'elsewhere', state: 'completed' }),
      pending: makeTaskRecord({ id: 'private-pending', state: 'delivered' }),
    },
  })
  const state = service.agenda.read()
  const runs = ['finished', 'failed', 'interrupted', 'sent', 'unconfirmed', 'finished'].map((status, i) =>
    ({ status, previous: i === 5, messageId: 'private-run-' + i, due: i, at: i }))
  service.agenda.read = () => ({ ...state, plans: [{ id: 'private-plan', text: 'private-text', runs }] })
  const approval = service.confirmations.ask({ title: 'private-title', body: 'private-action' })
  const report = service.personalState()
  const { tasks, plans, approvals } = service.notices()
  assert.equal(tasks.length, 1)
  assert.deepEqual(plans.map(row => row.state), ['finished', 'failed', 'interrupted'])
  assert.deepEqual(plans.map(row => row.id), report.plans[0].runs.slice(0, 3).map(run => run.noticeId))
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].id, report.requests[0].noticeId)
  assert.ok(approvals[0].ttl > 0 && approvals[0].ttl <= 120000)
  assert.doesNotMatch(JSON.stringify(service.notices()), /private|target-1|bot-session/)
  assert.throws(() => service.confirmations.settle(approvals[0].id, true))
  service.confirmations.settle(report.requests[0].id, true)
  await approval
  assert.deepEqual(service.notices().approvals, [])
  assert.equal(tasks[0].id, (await service.characterStatus()).results[0].noticeId)
  service._titleMap = () => { throw new Error('no reads of session metadata') }
  assert.deepEqual(service.notices().tasks, tasks)
  assert.deepEqual(createHarness({ withBot: false }).service.notices().tasks, [])
})

function queuedMessage(id, senderSessionId, seq = 10) {
  return { type: 'agent/inbox/spliced', seq, data: {
    target: 'next-step', start: 0, inserted: [{ id, source: { kind: 'agent-message', senderSessionId } }],
  } }
}

test('durable inbox evidence survives slow queues and rejects stale, replaced or foreign messages', async () => {
  const pending = queuedMessage('ours', 'bot-session')
  const remove = { type: pending.type, seq: 11, data: {
    target: 'next-step', removedCount: 1, start: 0, outcome: 'canceled', inserted: [],
  } }
  for (const [events, expected] of [
    [[pending], 'delivered'],
    [[pending, remove], 'failed'],
    [[pending, { ...remove, data: { ...remove.data, inserted: pending.data.inserted } }], 'delivered'],
    [[pending, { ...remove, data: { ...remove.data, inserted: queuedMessage('new', 'bot-session').data.inserted } }], 'failed'],
    [[queuedMessage('ours', 'bot-session', 9)], 'unknown'],
    [[queuedMessage('ours', 'wrong')], 'unknown'],
    [[queuedMessage('different', 'bot-session')], 'unknown'],
    [[{ ...pending, data: { ...pending.data, start: 1 } }], 'unknown'],
  ]) {
    const { service, tasks, addSession, state } = createHarness({ initialTasks: {
      work: makeTaskRecord({ id: 'work', state: 'dispatching', baselineSeq: 10, messageId: 'ours', dispatchingAt: 1 }),
    } })
    addSession({ id: 'target-1', workspaceId: 'ws-1' })
    state.logs.set('target-1', events)
    await service.recover()
    assert.equal(tasks.get('work').state, expected)
    if (expected === 'failed') assert.equal(tasks.get('work').failureReason, 'queue-canceled')
    if (expected === 'delivered') {
      await service.recover()
      assert.equal(tasks.get('work').state, 'delivered')
    }
    assert.equal(state.steerCalls.length, 0)
    assert.equal(state.followups.length, 0)
  }
})

test('a lost steer acknowledgement does not release the next task to the same target', async () => {
  const { service, tasks, state, addSession } = createHarness({ initialTasks: {
    one: makeTaskRecord({ id: 'one' }), two: makeTaskRecord({ id: 'two' }),
  } })
  const { agent } = addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const sent = []
  agent.steer = message => {
    sent.push(message)
    state.logs.set(agent.id, [queuedMessage(message.id, message.source.senderSessionId)])
    throw Error('lost acknowledgement')
  }
  await service.pump()
  await service.pump()
  assert.equal(sent.length, 1)
  assert.equal(tasks.get('one').state, 'delivered')
  assert.equal(tasks.get('two').state, 'queued')
  assert.equal(state.followups.length, 0)
})

test('an unavailable log is retried without duplicating task or receipt after restart', async () => {
  const { service, tasks, state, ctx, addSession } = createHarness({ initialTasks: {
    one: makeTaskRecord({ id: 'one', state: 'dispatching', baselineSeq: 10, messageId: 'input' }),
    two: makeTaskRecord({ id: 'two', state: 'completed', notificationStatus: 'sending', notificationMessageId: 'receipt' }),
  } })
  addSession({ id: 'target-1', workspaceId: 'ws-1' })
  const read = ctx.sessionQuery.readSession
  ctx.sessionQuery.readSession = async () => { throw Error('busy') }
  await service.recover()
  assert.equal(tasks.get('one').state, 'dispatching')
  assert.equal(tasks.get('two').notificationStatus, 'sending')
  state.logs.set('target-1', [queuedMessage('input', 'bot-session')])
  state.logs.set('bot-session', [queuedMessage('receipt', 'target-1')])
  ctx.sessionQuery.readSession = read
  await service.reconcile()
  assert.equal(tasks.get('one').state, 'delivered')
  assert.equal(tasks.get('two').notificationStatus, 'sent')
  assert.deepEqual(state.steerCalls, [])
  assert.deepEqual(state.followups, [])
})

test('receipt retry checks the durable queue even when older builds recorded a failure', async () => {
  const { service, tasks, state, ctx } = createHarness({ initialTasks: {
    work: makeTaskRecord({ id: 'work', state: 'completed', notificationStatus: 'failed', notificationMessageId: 'receipt' }),
  } })
  const retry = () => service.ownerAction({ action: 'retryNotice', id: 'work' })
  const read = ctx.sessionQuery.readSession
  ctx.sessionQuery.readSession = async () => { throw Error('busy') }
  await assert.rejects(retry)
  ctx.sessionQuery.readSession = read
  state.logs.set('bot-session', [queuedMessage('receipt', 'target-1')])
  await retry()
  assert.equal(tasks.get('work').notificationStatus, 'sent')
  await assert.rejects(retry)
  assert.deepEqual(state.followups, [])
})

test('token exhaustion retains partial output without certifying completion', async () => {
  const { service, state, tasks, addSession } = createHarness({ initialTasks: {
    work: makeTaskRecord({ id: 'work', state: 'delivered', baselineSeq: 10, messageId: 'ours' }),
  } })
  addSession({ id: 'target-1', workspaceId: 'ws-1' })
  state.logs.set('target-1', [
    { type: 'turn/start', seq: 10, data: { turn: 2 } },
    { type: 'user/message', seq: 11, data: queuedMessage('ours', 'bot-session').data.inserted[0] },
    { type: 'assistant/message', seq: 12, data: { turn: 2, message: { content: [{ type: 'text', text: 'partial' }] } } },
    { type: 'turn/end', seq: 13, data: { turn: 2, reason: { kind: 'max-tokens' } } },
  ])
  await service.recover()
  const task = tasks.get('work')
  assert.equal(task.state, 'unknown')
  assert.equal(task.failureReason, 'max-tokens')
  assert.equal(task.resultText, 'partial')
})
