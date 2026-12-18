import { visibleTools } from './capabilities.js'

// Only first-party additions warrant resetting an old declaration series.
// Ordinary MCP churn, permission changes and new models belong to DSH.
const marker = 'personal_bot_capabilities'
const additions = [
  marker, 'personal_bot_cloud', 'personal_bot_agenda',
  'personal_bot_create_workspace', 'personal_bot_desktop', 'present',
]

function needsUpgrade(ctx, service, agent, step) {
  if (!agent || !service.isRegisteredBot(agent)) return false
  const session = agent.session
  const previous = session?.requestHeader?.()
  if (!previous || !Array.isArray(previous.tools)) return false

  // Ask only about tools visible to this agent. Never mount a new preset,
  // change the tool scope or synthesize declarations in a stored request.
  if (step && step.agent !== agent) return false
  const { has } = visibleTools(ctx.tools, agent, step)
  if (has(marker) !== true) return false
  const last = new Set(previous.tools.map(tool => tool.name))
  if (additions.some(name => !last.has(name) && has(name) === true)) return true

  const cloud = 'personal_bot_cloud'
  const oldGestures = previous.tools.find(tool => tool.name === cloud)?.parameters?.properties?.type?.enum
  if (Array.isArray(oldGestures) && !oldGestures.includes('right_click') && has(cloud) === true) {
    const live = step?.declarations ?? ctx.tools.getAll?.(agent)
    const gestures = live?.find(tool => tool.name === cloud)?.parameters?.properties?.type?.enum
    if (Array.isArray(gestures) && gestures.includes('right_click')) return true
  }

  // A resumed session can have the agenda tool by name but still reject its
  // new parameter. Require evidence of both schemas to avoid repeated resets.
  const agenda = 'personal_bot_agenda'
  const old = previous.tools.find(tool => tool.name === agenda)?.parameters?.properties
  if (old?.operation && has(agenda) === true) {
    const live = step?.declarations ?? ctx.tools.getAll?.(agent)
    const current = live?.find(tool => tool.name === agenda)?.parameters?.properties
    if (!old.topic && current?.topic) return true
    if (!old.project && current?.project) return true
    const before = old.operation.enum
    const after = current?.operation?.enum
    if (Array.isArray(before) && Array.isArray(after) && !before.includes('progress') && after.includes('progress')) return true
  }

  // A previous post-upgrade request may already have logged the new names
  // as deferred additions. Rebase those too, once. The next admitted header
  // then becomes the baseline; no migration flag or transcript edit is needed.
  const history = session.toolHistory?.()
  if (!Array.isArray(history?.tools) || !Array.isArray(history.updates) || !history.updates.length) return false
  const baseline = new Set(history.tools.map(tool => tool.name))
  const deferred = additions.filter(name => !baseline.has(name) && last.has(name) && has(name) === true)
  return deferred.length > 0 && history.updates.some(update =>
    update.additions?.some(tool => deferred.includes(tool.name)))
}

export function installUpgrade(ctx, service) {
  return ctx.on?.('agent/pre-step', async ({ agent, signal, toolStep }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || decision.startsRequestSeries || signal?.aborted) return decision
    try {
      if (needsUpgrade(ctx, service, agent, toolStep)) return { ...decision, startsRequestSeries: true }
    } catch {
      // A missing legacy API, unloaded registry or unreadable projection
      // must not prevent the host from handling this step normally.
    }
    return decision
  })
}
