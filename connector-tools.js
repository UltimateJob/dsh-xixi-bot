/**
 * dsh-xixi-bot — connector tool half (`dsh-xixi-bot/connector-tools`).
 *
 * Registers one tool per operation of the platform's own connectors: GitHub,
 * Feishu, GitLab, WeCom and email. The service checks sharing and confirms writes.
 */
import { CONNECTORS } from './src/host/connectors.js'
import { toolOutput } from './src/host/tool-output.js'
import { toToolError } from './src/host/errors.js'

export const name = 'personal-bot-connector-tools'
export const inject = ['tools', 'personalBot']

function textRender(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

function defineTools(service) {
  const tools = []
  for (const connector of CONNECTORS) {
    for (const operation of connector.tools) {
      tools.push({
        name: `pb_${connector.id}_${operation.name}`,
        description: `${connector.name.en}: ${operation.description} Requires the ${connector.name.en} connector to be connected in the DSH Xixi Bot panel.`,
        parameters: operation.parameters,
        output: { schema: { type: 'object' }, render: textRender },
        host: 'independent',
        execute: async (args, exec) => {
          exec.signal?.throwIfAborted?.()
          try {
            const result = await service.runOperation(exec.agent, connector.id, operation.name, args, exec.signal)
            exec.signal?.throwIfAborted?.()
            return toolOutput(Array.isArray(result) ? { items: result } : result)
          } catch (error) {
            throw toToolError(error)
          }
        },
      })
    }
  }
  return tools
}

export function apply(ctx) {
  ctx.effect(() => {
    for (const tool of defineTools(ctx.personalBot)) ctx.tools.register(tool)
  }, 'personal-bot connector tools')
}
