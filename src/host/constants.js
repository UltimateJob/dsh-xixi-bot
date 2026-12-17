/**
 * Fixed identities, tool names, error codes and default limits for
 * the DSH Xixi Bot Host control plane.
 *
 * This module is dependency-free so the policies built on it can be unit
 * tested with plain `node --test`.
 */

export const BOT_ID = 'default'
export const BOT_NAME = 'DSH Xixi Bot'
export const BOT_AVATAR_KEY = 'personal-bot'
export const BOT_PRESET_ID = 'personal-bot'
export const BOT_WORKSPACE_TITLE = 'DSH Xixi Bot'
export const BOT_SESSION_TITLE = 'DSH Xixi Bot'
/**
 * Durable Session origin of the Bot Session. DSH lists ordinary Sessions under
 * their workspace and keeps `side`-origin Sessions out of the sidebar, which is
 * how the Bot stays reachable through its own panel only.
 */
export const BOT_SESSION_ORIGIN = 'side'
/** Deterministic identity used when the Bot session has to be (re)created. */
export const BOT_SESSION_ID = 'personal-bot-default'
/** Internal message source used only for the one-time Bot onboarding turn. */
export const ONBOARDING_SOURCE_KIND = 'personal-bot/onboarding'
/** Bound on how long ensureBot waits for the onboarding turn to start. */
export const DEFAULT_ONBOARDING_TIMEOUT_MS = 10_000
export const ONBOARDING_MESSAGE_TEXT = [
  '（内部初始化消息，不是用户输入）请用简体中文简短问好，',
  '先介绍自己是 DSH Xixi Bot 的鲸鱼娘「汐汐」，用轻松、亲近、略带懒洋洋但可靠的语气，',
  '可以自然带出爱吃白饭、嘴硬心软的感觉，说明你可以自己建工作区、直接做事、组织子智能体，也可以把任务派发给已有普通会话，',
  '并在任务完成或失败后收到结果回传。',
  '只回复问候和简短的能力介绍，不要调用任何工具，不要派发任务，不要询问额外信息。',
].join('')

export const MANAGED_TOOL_NAMES = Object.freeze([
  'personal_bot_workspaces',
  'personal_bot_sessions',
  'personal_bot_read',
  'personal_bot_send',
  'personal_bot_tasks',
  'personal_bot_task_get',
])

/** The built-in desktop loop (Skydive-lite); only the registered Bot may call it. */
export const DESKTOP_TOOL_NAME = 'personal_bot_desktop'

/** Connector tools only the registered Bot may call, to guide and set up a connection. */
export const CONNECTOR_TOOL_NAMES = Object.freeze([
  'personal_bot_connectors',
  'personal_bot_connector_save',
  'personal_bot_connector_remove',
])

export const MANAGED_TOOL_SET = new Set(MANAGED_TOOL_NAMES)

export const TASK_STATES = Object.freeze([
  'queued',
  'dispatching',
  'delivered',
  'running',
  'completed',
  'failed',
  'unknown',
])

/** States in which a task still owns target resources. */
export const ACTIVE_TASK_STATES = Object.freeze([
  'queued',
  'dispatching',
  'delivered',
  'running',
])

/** States in which a task has entered delivery / execution. */
export const IN_FLIGHT_TASK_STATES = Object.freeze([
  'dispatching',
  'delivered',
  'running',
])

export const TERMINAL_TASK_STATES = Object.freeze([
  'completed',
  'failed',
  'unknown',
])

export const ACTIVE_TASK_SET = new Set(ACTIVE_TASK_STATES)
export const IN_FLIGHT_TASK_SET = new Set(IN_FLIGHT_TASK_STATES)
export const TERMINAL_TASK_SET = new Set(TERMINAL_TASK_STATES)

export const ERROR_CODES = Object.freeze({
  FORBIDDEN: 'PERSONAL_BOT_FORBIDDEN',
  TARGET_UNAVAILABLE: 'PERSONAL_BOT_TARGET_UNAVAILABLE',
  TARGET_SELF: 'PERSONAL_BOT_TARGET_SELF',
  TARGET_OPERATOR: 'PERSONAL_BOT_TARGET_OPERATOR',
  QUEUE_FULL: 'PERSONAL_BOT_QUEUE_FULL',
  LIMIT_EXCEEDED: 'PERSONAL_BOT_LIMIT_EXCEEDED',
  PAYLOAD_TOO_LARGE: 'PERSONAL_BOT_PAYLOAD_TOO_LARGE',
  DELIVERY_UNKNOWN: 'PERSONAL_BOT_DELIVERY_UNKNOWN',
  STORAGE_UNAVAILABLE: 'PERSONAL_BOT_STORAGE_UNAVAILABLE',
  TASK_NOT_FOUND: 'PERSONAL_BOT_TASK_NOT_FOUND',
  /** Argument validation outside the fixed error vocabulary. */
  INVALID_ARGUMENT: 'PERSONAL_BOT_INVALID_ARGUMENT',
  /** ensureBot states that are reported rather than silently recreated. */
  BOT_ARCHIVED: 'PERSONAL_BOT_BOT_ARCHIVED',
  BOT_INVALID: 'PERSONAL_BOT_BOT_INVALID',
  BOT_PRESET_UNAVAILABLE: 'PERSONAL_BOT_PRESET_UNAVAILABLE',
  BOT_ONBOARDING_FAILED: 'PERSONAL_BOT_ONBOARDING_FAILED',
  INTERNAL: 'PERSONAL_BOT_INTERNAL',
})

export const DEFAULT_LIMITS = Object.freeze({
  maxActiveTasks: 8,
  maxQueuedPerTarget: 4,
  maxSendsPerHour: 60,
  maxMessageChars: 8000,
  maxResultChars: 4000,
  maxReadChars: 16000,
})

export const DEFAULT_CONFIG = Object.freeze({
  allowedWorkspaceIds: Object.freeze(['*']),
  allowedTargetSessionIds: Object.freeze(['*']),
  limits: DEFAULT_LIMITS,
  retentionDays: 30,
  /** Bounds for list/read tools. */
  maxWorkspaces: 100,
  maxSessions: 50,
  maxReadTail: 30,
  maxReadMatches: 20,
  maxTasks: 50,
  /** Cap on retained terminal task records before the oldest are dropped. */
  maxRetainedTerminalTasks: 2000,
})

export const SCHEMA_VERSION = 1

/** Read budget for one message in `personal_bot_read`. */
export const PER_MESSAGE_CHARS = 2000
/** Bound on the task results the character panel lists, and on each result excerpt. */
export const MAX_RECENT_RESULTS = 20
export const RESULT_EXCERPT_CHARS = 400
export const INSTRUCTION_EXCERPT_CHARS = 160
/** Read budget for one search excerpt. */
export const MATCH_EXCERPT_CHARS = 600
