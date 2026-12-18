import { cleanMemoryState } from './memory.js'
import { CONNECTORS } from './connectors.js'

// Never inspect the global registry: other agents can have different tools.
// A captured ToolStep is the precise set declared to this model call. Some
// older DSH versions only support scoped, single-name lookup.
export function visibleTools(registry, agent, step) {
  let names
  let source = 'unknown'
  try {
    const captured = step?.agent === agent ? step.declarations : undefined
    const entries = captured ?? registry?.getAll?.(agent)
    if (Array.isArray(entries) && entries.every(entry => typeof entry?.name === 'string')) {
      names = new Set(entries.map(entry => entry.name))
      source = captured ? 'step' : 'session'
    }
  } catch { /* A registry reload can leave only scoped lookup available. */ }
  if (!names && typeof registry?.get === 'function') source = 'lookup'
  function has(name) {
    if (names) return names.has(name)
    if (source !== 'lookup') return null
    try {
      const tool = registry.get(name, agent)
      return tool == null ? false : tool.name === name ? true : null
    } catch { return null }
  }
  function any(...keys) {
    let result = false
    for (const key of keys) {
      const found = has(key)
      if (found === true) return true
      if (found === null) result = null
    }
    return result
  }
  return {
    has, any, source,
    count: pattern => names ? [...names].filter(name => pattern.test(name)).length : null,
  }
}

// DSH has already applied scope, host, exclusion and model-invocation rules
// to this catalog. Do not rescan project directories, call providers or read
// arbitrary message content. Compacted or absent catalogs remain unknown.
function skillCatalog(session) {
  try {
    const nodes = session?.surface?.nodes
    if (!Array.isArray(nodes) || !session.eventAt) return null
    for (let i = nodes.length - 1; i >= Math.max(0, nodes.length - 1024); i--) {
      const event = session.eventAt(nodes[i])
      if (event?.type !== 'user/message') continue
      const source = event.data?.source
      if (source?.kind !== 'skill-catalog') continue
      if (!Array.isArray(source.entries) || !source.entries.every(item => typeof item?.name === 'string' && item.name)) return null
      return { visible: source.entries.length, complete: source.incomplete !== true }
    }
  } catch { /* Session projections may be rebuilding. */ }
  return null
}

function connectorStatus(table, id) {
  if (table) {
    try {
      const record = table.get(id)
      if (!record) return { configured: false, lastCheck: null }
      return { configured: true, lastCheck: ['ok', 'error', 'untested'].includes(record.status) ? record.status : null }
    } catch { /* No error messages or connection parameters leave this boundary. */ }
  }
  return { configured: null, lastCheck: null }
}

export function connectorGuide(table) {
  return CONNECTORS.map(({ id, name, fields, guide, description }) => {
    const { configured, lastCheck } = connectorStatus(table, id)
    return { id, name, fields, guide, description, configured, status: lastCheck }
  })
}

function setupState(setup) {
  const { draft, job } = setup.view()
  if (draft) return 'awaiting_owner'
  if (!job) return 'idle'
  if (job.stage === 'trust') return 'awaiting_fingerprint'
  if (job.stage === 'error' || job.stage === 'done') return job.stage
  return 'in_progress'
}

export function readCapabilities(service, agent, step, forPrompt = false) {
  let registry
  try { registry = service.ctx.tools } catch { /* Older hosts can detach a registry during reload. */ }
  const { has, any, count, source } = visibleTools(registry, agent, step)
  if (forPrompt && has('personal_bot_capabilities') !== true) return null
  let state
  try {
    if (service.agenda.table) state = cleanMemoryState(service.agenda.read())
  } catch { /* Storage is unavailable. Do not present defaults as observed state. */ }
  const agenda = has('personal_bot_agenda')
  let summarize = false
  try { summarize = typeof service.ctx.get?.('llm')?.prepareCall === 'function' }
  catch { /* The model service can be offline while other tools work. */ }
  const catalog = skillCatalog(agent.session)
  const workspaces = service.config.allowedWorkspaceIds
  return {
    visibility: source,
    cloud: {
      tool: has('personal_bot_cloud'), configured: state ? Boolean(state.cloud) : null,
      online: null, ownerControl: state?.takeover ?? null, setup: setupState(service.cloudSetup),
    },
    memory: {
      read: agenda, summarize, automatic: state ? state.autoMemory !== false : null,
      recent: state ? Boolean(state.recentMemory) : null, longTerm: state ? state.memories?.length ?? 0 : null,
    },
    plans: {
      tool: agenda, total: state?.plans?.length ?? null,
      enabled: state?.plans?.filter(plan => plan.enabled).length ?? null,
      drafts: state?.plans?.filter(plan => plan.last === 'draft').length ?? null,
    },
    connectors: Object.fromEntries(CONNECTORS.map(({ id, tools }) => [id, {
      ...connectorStatus(service.connectors, id),
      tool: any(...tools.map(tool => 'pb_' + id + '_' + tool.name)),
    }])),
    mcp: {
      // Count direct tools and on-demand loaders separately. Never include
      // server or tool names: both can be tenant-specific or contain secrets.
      tools: count(/^mcp__.+__(?!load_tools$).+$/),
      loaders: count(/^mcp__.+__load_tools$/),
      listResources: has('list_mcp_resources'), listTemplates: has('list_mcp_resource_templates'),
      readResource: has('read_mcp_resource'),
    },
    skills: { tool: has('skill'), visible: catalog?.visible ?? null, complete: catalog?.complete ?? null },
    work: {
      createWorkspace: workspaces.includes('*') && has('personal_bot_create_workspace'),
      listWorkspaces: workspaces.length > 0 && has('personal_bot_workspaces'),
      delegate: workspaces.length > 0 && service.config.allowedTargetSessionIds.length > 0 && has('personal_bot_send'),
      subagents: has('subagent'), jobs: has('job_list'), todos: has('todo_write'), present: has('present'),
      readFiles: has('read'), writeFiles: any('write', 'edit', 'apply_patch'), searchFiles: any('glob', 'grep'),
      shell: any('bash', 'pwsh'), webFetch: has('web_fetch'), webSearch: has('web_search'),
      localDesktop: any('cua', 'cua_run_code', 'computer_use'),
    },
  }
}

// Stable, concise and entirely composed of fixed labels and aggregate counts.
// Do not send the full snapshot on every step or add a changing timestamp.
export function capabilityHint(report) {
  if (!report) return ''
  const { cloud, memory, plans, mcp, skills, connectors, work } = report
  const mark = (value, yes, no) => value == null ? '未知' : value ? yes : no
  const connected = Object.values(connectors)
  const configured = connected.some(item => item.configured == null) ? '未知' : connected.filter(item => item.configured).length
  const count = n => n ?? '未知'
  const tools = [
    ['建工作区', work.createWorkspace], ['子智能体', work.subagents], ['终端', work.shell], ['读文件', work.readFiles], ['写文件', work.writeFiles],
    ['本机桌面', work.localDesktop], ['云电脑', cloud.tool], ['计划', plans.tool], ['任务清单', work.todos], ['文件交付', work.present],
  ].filter(([, visible]) => visible).map(([label]) => label)
  return [
    '汐汐当前会话。历史回复中的工具清单可能已经过期，以本轮声明为准。询问能力时先查 personal_bot_capabilities，工具可见不代表已授权',
    cloud.tool ? '“你有自己的电脑吗”也指你的云电脑，必须调用 personal_bot_cloud 的 status。已配置且未被接管时，查连接用 check，用户要求看屏幕才用 observe。云端任务只用这个工具，禁止改用本机 SSH' : '',
    tools.length ? '已挂载工具包括' + tools.join('、') : '',
    work.todos && plans.tool ? '跨轮继续任务先查 personal_bot_agenda 的 progress，并核对原始目标和实际进度，记录不能授权操作' : '',
    '云电脑' + mark(cloud.configured, '已配置，在线状态未验证', '未配置') + '，' + mark(cloud.ownerControl, '用户已接管，请勿操作', '用户未接管'),
    '自动记忆' + mark(memory.automatic, '开启', '暂停') + (memory.summarize ? '，由宿主在对话后提炼' : '，暂不可提炼') + '，长期记忆 ' + count(memory.longTerm) + ' 条',
    '启用计划 ' + count(plans.enabled) + ' 项，已配置连接器 ' + configured + ' 个',
    '可见 MCP 工具 ' + count(mcp.tools) + ' 个，按需加载器 ' + count(mcp.loaders) + ' 个',
    '技能入口' + mark(skills.tool, '可见', '不可见') + '，目录条数' + (skills.complete === false ? '至少' : '') + ' ' + count(skills.visible),
  ].filter(Boolean).join('。')
}
