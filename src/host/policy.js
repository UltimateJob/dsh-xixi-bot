/**
 * Guard, caller identity, and target eligibility policies.
 *
 * Everything here is synchronous and pure so the Host guard can evaluate it
 * on every tool call without caching permissions.
 */
import {
  BOT_PRESET_ID,
  ERROR_CODES,
  MANAGED_TOOL_SET,
} from './constants.js'

/**
 * Resolve the preset a Session/Agent is currently composed under. The
 * recorded selection wins; a live composition or the creation header covers
 * the window before the first turn records `agent-preset/selected`.
 * @param {{recordedPreset?: string|null, composedPreset?: string|null, headerPreset?: string|null}} input
 * @returns {string|null}
 */
export function resolveEffectivePreset(input = {}) {
  return input.recordedPreset ?? input.composedPreset ?? input.headerPreset ?? null
}

/**
 * Whether a caller is the one registered DSH Xixi Bot session.
 * @param {null|undefined|{agentId: string, sessionId: string, origin?: string|null, presetId?: string|null}} caller
 * @param {{sessionId: string}|null|undefined} botProfile
 * @returns {boolean}
 */
export function isRegisteredBotCaller(caller, botProfile) {
  if (!caller || !botProfile) return false
  if (caller.sessionId !== botProfile.sessionId) return false
  // The Agent's identity must be its own Session identity (never a child).
  if (caller.agentId !== caller.sessionId) return false
  if (caller.origin === 'subagent') return false
  return caller.presetId === BOT_PRESET_ID
}

/**
 * Decide one tool call.
 *
 * Registered Bot: every tool its Session mounts is allowed; what it can do
 * is decided by its preset, by DSH's own approvals, and by its prompt. Any
 * other caller: the Bot's own tools are refused, unrelated tools are left to
 * the rest of the pipeline.
 * @param {{toolName: string, caller?: object|null, botProfile?: object|null}} input
 * @returns {null|{code: string, message: string}}
 */
export function guardVerdict({ toolName, caller, botProfile }) {
  if (isRegisteredBotCaller(caller, botProfile)) return null
  if (MANAGED_TOOL_SET.has(toolName) || (typeof toolName === 'string' && toolName.startsWith('personal_bot_'))) {
    return {
      code: ERROR_CODES.FORBIDDEN,
      message: `only the registered DSH Xixi Bot may use "${toolName}"`,
    }
  }
  return null
}

/**
 * Whether a "*" or explicit list admits one value.
 * @param {readonly string[]} list
 * @param {string|undefined|null} value
 */
export function allowsValue(list, value) {
  if (!Array.isArray(list)) return false
  if (list.includes('*')) return true
  if (value === undefined || value === null) return false
  return list.includes(value)
}

/**
 * Whether a workspace id is in the allowed scope.
 * @param {readonly string[]} allowedWorkspaceIds
 * @param {string|undefined|null} workspaceId
 */
export function workspaceAllowed(allowedWorkspaceIds, workspaceId) {
  if (Array.isArray(allowedWorkspaceIds) && allowedWorkspaceIds.includes('*')) return true
  if (workspaceId === undefined || workspaceId === null) return false
  return Array.isArray(allowedWorkspaceIds) && allowedWorkspaceIds.includes(workspaceId)
}

/**
 * Whether a header describes an ordinary top-level Session (not a subagent or
 * side conversation). `rewind` Sessions are ordinary for this purpose.
 * @param {{origin?: string|null}|null|undefined} header
 */
export function isOrdinaryHeader(header) {
  const origin = header?.origin
  return origin !== 'subagent' && origin !== 'side'
}

/**
 * Judge whether a Session may be targeted by read/send.
 *
 * @param {object} input
 * @param {string} input.callerSessionId
 * @param {string|null|undefined} input.registeredBotSessionId
 * @param {{sessionId: string, origin?: string|null, presetId?: string|null, archived?: boolean, exists?: boolean, workspaceId?: string|null}|null} input.target
 * @param {readonly string[]} input.allowedWorkspaceIds
 * @param {readonly string[]} input.allowedTargetSessionIds
 * @returns {{ok: true}|{ok: false, code: string}}
 */
export function assessTargetEligibility(input) {
  const {
    callerSessionId,
    registeredBotSessionId,
    target,
    allowedWorkspaceIds,
    allowedTargetSessionIds,
  } = input
  const unavailable = { ok: false, code: ERROR_CODES.TARGET_UNAVAILABLE }
  if (!target || target.exists === false) return unavailable
  if (typeof target.sessionId !== 'string' || target.sessionId.length === 0) return unavailable
  if (target.sessionId === callerSessionId) return { ok: false, code: ERROR_CODES.TARGET_SELF }
  if (registeredBotSessionId && target.sessionId === registeredBotSessionId) {
    return { ok: false, code: ERROR_CODES.TARGET_OPERATOR }
  }
  if (target.presetId === BOT_PRESET_ID) return { ok: false, code: ERROR_CODES.TARGET_OPERATOR }
  if (target.archived === true) return unavailable
  if (target.origin === 'subagent' || target.origin === 'side') return unavailable
  if (!allowsValue(allowedTargetSessionIds, target.sessionId)) return unavailable
  if (!workspaceAllowed(allowedWorkspaceIds, target.workspaceId)) return unavailable
  return { ok: true }
}

/**
 * Pick the task selected by `personal_bot_tasks` state filter.
 * @param {string} taskState
 * @param {string|undefined} filter
 */
export function taskStateMatches(taskState, filter) {
  if (filter === undefined) return true
  if (filter === 'active') return ['queued', 'dispatching', 'delivered', 'running'].includes(taskState)
  if (filter === 'terminal') return ['completed', 'failed', 'unknown'].includes(taskState)
  return taskState === filter
}
