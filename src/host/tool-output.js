// DSH validates the native return value before calling output.render. Remove
// absent optional object fields here, including inside rows, so an undefined
// setup stage or a missing recent summary can't invalidate an entire tool.
export function toolOutput(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (Number.isFinite(value)) return Object.is(value, -0) ? 0 : value
  if (Array.isArray(value)) return Array.from(value, toolOutput)
  if (typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .map(([key, field]) => [key, toolOutput(field)]))
  }
  throw new Error('Invalid tool response. Check the result before retrying.')
}
