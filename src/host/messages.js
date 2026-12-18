/**
 * Builds identified user-role messages for Host-driven delivery.
 *
 * `createUserMessage` is available at `@deepseek-ai/dsh-llm`, but this local
 * constructor keeps the Host plugin free of runtime package-resolution
 * requirements while reproducing the same durable message shape.
 */
import { randomUUID } from 'node:crypto'

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value
  for (const key of Object.keys(value)) deepFreeze(value[key])
  return Object.freeze(value)
}

/**
 * One identified user-role message with a fixed source. Only text content is
 * produced.
 * @param {{id?: string, source: object, text: string}} input
 */
export function createTextUserMessage({ id = randomUUID(), source, text }) {
  return deepFreeze({
    id,
    role: 'user',
    content: [{ type: 'text', text }],
    source,
  })
}

/**
 * One user-role message attributed to another Session through the standard
 * `agent-message` source.
 * @param {{senderSessionId: string, text: string}} input
 */
export function createAgentTextMessage({ senderSessionId, text }) {
  return createTextUserMessage({
    source: {
      kind: 'agent-message',
      form: 'relay',
      senderSessionId,
    },
    text,
  })
}
