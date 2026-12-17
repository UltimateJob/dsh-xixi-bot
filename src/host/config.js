/**
 * Host plugin configuration normalization and DSH home resolution.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG, DEFAULT_LIMITS, DEFAULT_ONBOARDING_TIMEOUT_MS } from './constants.js'

function normalizeStringList(value, fallback) {
  if (value === undefined || value === null) return [...fallback]
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length === 0 ? [] : [trimmed]
  }
  if (!Array.isArray(value)) return [...fallback]
  return value.filter(entry => typeof entry === 'string' && entry.trim().length > 0).map(entry => entry.trim())
}

function boundedInt(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback
  if (value < min) return fallback
  return Math.min(max, value)
}

export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const limitsInput = input.limits !== null && typeof input.limits === 'object' && !Array.isArray(input.limits)
    ? input.limits
    : {}
  const limits = {
    maxActiveTasks: boundedInt(limitsInput.maxActiveTasks, DEFAULT_LIMITS.maxActiveTasks, 1, 64),
    maxQueuedPerTarget: boundedInt(limitsInput.maxQueuedPerTarget, DEFAULT_LIMITS.maxQueuedPerTarget, 0, 64),
    maxSendsPerHour: boundedInt(limitsInput.maxSendsPerHour, DEFAULT_LIMITS.maxSendsPerHour, 1, 10000),
    maxMessageChars: boundedInt(limitsInput.maxMessageChars, DEFAULT_LIMITS.maxMessageChars, 1, 100000),
    maxResultChars: boundedInt(limitsInput.maxResultChars, DEFAULT_LIMITS.maxResultChars, 0, 50000),
    maxReadChars: boundedInt(limitsInput.maxReadChars, DEFAULT_LIMITS.maxReadChars, 1000, 200000),
  }
  return {
    allowedWorkspaceIds: normalizeStringList(input.allowedWorkspaceIds, DEFAULT_CONFIG.allowedWorkspaceIds),
    allowedTargetSessionIds: normalizeStringList(input.allowedTargetSessionIds, DEFAULT_CONFIG.allowedTargetSessionIds),
    limits,
    retentionDays: boundedInt(input.retentionDays, DEFAULT_CONFIG.retentionDays, 1, 3650),
    onboardingTimeoutMs: boundedInt(input.onboardingTimeoutMs, DEFAULT_ONBOARDING_TIMEOUT_MS, 100, 60_000),
    maxWorkspaces: DEFAULT_CONFIG.maxWorkspaces,
    maxSessions: DEFAULT_CONFIG.maxSessions,
    maxReadTail: DEFAULT_CONFIG.maxReadTail,
    maxReadMatches: DEFAULT_CONFIG.maxReadMatches,
    maxTasks: DEFAULT_CONFIG.maxTasks,
    maxRetainedTerminalTasks: DEFAULT_CONFIG.maxRetainedTerminalTasks,
  }
}

/**
 * `$DSH_HOME`, falling back to `~/.dsh` like the harness home resolver.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [home]
 */
export function resolveDshHome(env = process.env, home = homedir()) {
  const fromEnv = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return fromEnv.length > 0 ? fromEnv : join(home, '.dsh')
}

/** Fixed Bot workspace directory: `$DSH_HOME/personal-bot/home`. */
export function botHomeDirectory(env = process.env, home = homedir()) {
  return join(resolveDshHome(env, home), 'personal-bot', 'home')
}
