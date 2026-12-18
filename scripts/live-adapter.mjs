// Shared by opt-in smoke tests only. No credentials or user configuration on disk.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { basename, resolve } from 'node:path'

if (!process.argv[2] || !process.env.DEEPSEEK_API_KEY) {
  console.error(`Set DEEPSEEK_API_KEY and run node scripts/${basename(process.argv[1])} /path/to/dsh-install`)
  process.exit(2)
}

const require = createRequire(resolve(process.argv[2], 'package.json'))
const { DeepSeekAdapter, resolveAdapterOptions } = require('@deepseek-ai/dsh-llm-deepseek')
const config = resolveAdapterOptions({ thinking: 'disabled' })
const endpoint = 'https://api.deepseek.com/anthropic'
assert.ok(config.baseURL === endpoint, 'Only the official endpoint is supported')
const user = randomUUID()
const route = { provider: 'deepseek-official', model: 'deepseek-flash' }
const adapter = new DeepSeekAdapter({
  options: () => config,
  resolveUserId: () => user,
  prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  async resolveAuth(connection, url) {
    assert.ok(url === endpoint && connection.baseURL === endpoint)
    return { headers: { 'x-api-key': process.env.DEEPSEEK_API_KEY } }
  },
})

export { adapter, route, require as requireDsh }
