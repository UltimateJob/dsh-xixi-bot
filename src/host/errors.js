/**
 * Error helpers. Every external failure carries a stable `PERSONAL_BOT_*`
 * code in addition to an actionable message; internal stacks and file paths
 * stay out of model-facing output.
 */
import { ERROR_CODES } from './constants.js'

export class PersonalBotError extends Error {
  /**
   * @param {string} code stable error code
   * @param {string} message actionable, non-sensitive description
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'PersonalBotError'
    this.code = code
  }
}

export function isPersonalBotError(error) {
  return error instanceof PersonalBotError
}

/**
 * Model-facing tool error. The tool registry renders a thrown error as
 * `Error: <message>`, so the code travels with the message.
 * @param {unknown} error
 * @returns {Error}
 */
export function toToolError(error) {
  if (error instanceof PersonalBotError) {
    const wrapped = new Error(`${error.code}: ${error.message}`)
    wrapped.name = 'PersonalBotError'
    wrapped.code = error.code
    return wrapped
  }
  if (error instanceof Error) return error
  return new Error(String(error))
}

/**
 * UI-facing JSON failure.
 * @param {unknown} error
 * @returns {{ ok: false, code: string, message: string }}
 */
export function toErrorResult(error) {
  if (error instanceof PersonalBotError) {
    return { ok: false, code: error.code, message: error.message }
  }
  return {
    ok: false,
    code: ERROR_CODES.INTERNAL,
    message: 'DSH Xixi Bot encountered an unexpected internal error.',
  }
}

/**
 * Wrap a storage/callback boundary with the stable storage error code.
 * @template T
 * @param {() => Promise<T> | T} operation
 * @param {string} [message]
 * @returns {Promise<T>}
 */
export async function withStorageError(operation, message = 'DSH Xixi Bot storage is unavailable.') {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof PersonalBotError) throw error
    throw new PersonalBotError(ERROR_CODES.STORAGE_UNAVAILABLE, message, { cause: error })
  }
}
