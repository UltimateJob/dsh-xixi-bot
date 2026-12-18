/**
 * dsh-xixi-bot — Host root plugin.
 *
 * Provides the singleton `personalBot` Cordis service, opens the plugin's
 * private storage domain, installs the tool Guard and Session/Agent
 * observers, and exposes the two same-origin owner-only Fetch routes used by
 * the Client UI:
 *
 *   GET  /api/personal-bot/bot
 *   GET  /api/personal-bot/status
 *   GET  /api/personal-bot/notices
 *   POST /api/personal-bot/bot/ensure
 *   GET  /api/personal-bot/connectors
 *   GET  /api/personal-bot/version
 *   POST /api/personal-bot/connectors/save
 *   POST /api/personal-bot/connectors/test
 *   POST /api/personal-bot/connectors/remove
 *
 * The preset-specific tools live in `./tools` and are mounted only by the
 * `personal-bot` agent preset.
 */
import { PersonalBotService } from './src/host/service.js'
import { setupAllowed } from './src/host/pair.js'
import { personalBotDomainSpec } from './src/host/store.js'

export const name = 'personal-bot-host'

/** When this Host code was loaded; a newer Client bundle means a restart is due. */
const BOOTED_AT = Date.now()

// Every service used by the control plane is required. The optional Client
// bridge (`connection`) is injected separately so headless profiles still
// load the Host plugin without a web surface.
export const inject = [
  'tools',
  'agents',
  'sessions',
  'sessionController',
  'sessionQuery',
  'workspaceRegistry',
  'agentPresets',
  'storageDomain',
]

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

export async function apply(ctx, config) {
  const domain = await ctx.storageDomain.open(personalBotDomainSpec)
  ctx.effect(() => () => domain.close(), 'personal-bot domain close')

  const service = new PersonalBotService({
    ctx,
    rawConfig: config,
    personal: domain.table('personal'),
    bots: domain.table('bots'),
    tasks: domain.table('tasks'),
    connectors: domain.table('connectors'),
    logger: ctx.logger,
  })

  // The Guard is monotonic and synchronous: it reads the registered Bot
  // record and the caller's current preset on every call.
  ctx.effect(() => ctx.tools.guard(service.guard), 'personal-bot tool guard')

  ctx.on('session/event', (session, event) => service.onSessionEvent(session, event))
  ctx.on('agent/status', payload => service.onAgentStatus(payload))
  ctx.on('agent/created', payload => service.onAgentCreated(payload))
  ctx.effect(() => () => service.dispose(), 'personal-bot service dispose')

  // Recover task state before the service becomes visible to tools/UI.
  await service.recover()

  ctx.provide('personalBot', service)

  // Minimal owner-only, same-origin UI bridge. Exact Fetch routes under /api
  // inherit Connection authentication, the Host/Origin fence, and the
  // owner-only rule enforced by the shared API handler.
  ctx.inject(['connection'], (connectionCtx) => {
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/bot',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => Response.json(await service.botState()),
    }), 'personal-bot bot state route')
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/status',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          return Response.json(await service.characterStatus())
        } catch (error) {
          ctx.logger.warn(`[dsh-xixi-bot] status route failed: ${errorMessage(error)}`)
          return Response.json(
            { ok: false, code: 'PERSONAL_BOT_INTERNAL', message: 'Unable to read the DSH Xixi Bot status.' },
            { status: 500 },
          )
        }
      },
    }), 'personal-bot status route')
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/notices',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: () => {
        try {
          return Response.json(service.notices(), { headers: { 'cache-control': 'no-store' } })
        } catch {
          return Response.json({ ok: false }, { status: 503 })
        }
      },
    }), 'personal-bot notices route')
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/bot/ensure',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => {
        // Fixed operation: no body, path, preset, session id, or other input
        // is accepted from the Client.
        try {
          return Response.json(await service.ensureBot())
        } catch (error) {
          ctx.logger.warn(`[dsh-xixi-bot] ensure route failed: ${errorMessage(error)}`)
          return Response.json(
            { ok: false, code: 'PERSONAL_BOT_INTERNAL', message: 'Unable to create the DSH Xixi Bot session.' },
            { status: 500 },
          )
        }
      },
    }), 'personal-bot bot ensure route')
  })

  // The platform's own connectors. The list carries no credential; a save
  // stores the credentials and proves them with one call.
  ctx.inject(['connection'], (connectionCtx) => {
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/personal',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async request => {
        try {
          if (request.method === 'POST') {
            if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null, { status: 415 })
            await service.ownerAction(await request.json())
          }
          return Response.json(await service.panelState(), { headers: { 'cache-control': 'no-store' } })
        } catch {
          return Response.json({ ok: false }, { status: 400 })
        }
      },
    }), 'personal-bot owner controls')
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/cloud',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async request => {
        if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return new Response(null, { status: 415 })
        const headers = { 'cache-control': 'no-store' }
        try {
          const input = await request.json()
          if (['pair', 'trust', 'cancel'].includes(input.type)) {
            if (!setupAllowed(request.headers)) return new Response(null, { status: 403 })
            if (input.cloudSession !== service.agenda.read().cloudSession) throw new Error('CHANGED')
            return Response.json(service.cloudSetup.owner(input), { headers })
          }
          return Response.json(await service.cloud.owner(input, request.signal), { headers })
        } catch (error) {
          const code = ['AUTH', 'HOST_KEY', 'OFFLINE', 'DESKTOP', 'TAKEOVER', 'NOT_CONFIGURED', 'BUSY', 'CHANGED', 'FOCUS'].includes(error.message) ? error.message : 'INVALID'
          return Response.json({ ok: false, code }, { headers })
        }
      },
    }), 'personal-bot cloud computer')
    const register = (path, handler) => connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const body = await request.json()
          const id = typeof body?.id === 'string' ? body.id : ''
          return Response.json({ ok: true, connector: await handler(id, body) })
        } catch (error) {
          const message = errorMessage(error)
          ctx.logger.warn(`[dsh-xixi-bot] connector route ${path} failed: ${message}`)
          return Response.json({ ok: false, message }, { status: 400 })
        }
      },
    }), `personal-bot connector route ${path}`)
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/connectors',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => Response.json({ connectors: service.connectorsList() }),
    }), 'personal-bot connectors route')
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: '/api/personal-bot/version',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => Response.json({ hostBootedAt: BOOTED_AT }),
    }), 'personal-bot version route')
    register('/api/personal-bot/connectors/save', (id, body) => service.connectorSave(id, body?.config))
    register('/api/personal-bot/connectors/test', (id) => service.connectorTest(id))
    register('/api/personal-bot/connectors/remove', (id) => service.connectorRemove(id))
  })

  // Notifications and queue recovery run outside plugin activation so a slow
  // target resume never delays profile startup.
  void service.start().catch((error) => {
    ctx.logger.warn(`[dsh-xixi-bot] startup scheduling failed: ${errorMessage(error)}`)
  })
}
