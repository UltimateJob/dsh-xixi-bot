import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { PersonalBotService } from '../src/host/service.js'

class FakeTable {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial))
  }

  get(key) {
    return this.map.get(key) ?? null
  }

  entries() {
    return this.map.entries()
  }

  async put(key, value) {
    this.map.set(key, value)
  }

  async delete(key) {
    return this.map.delete(key)
  }
}

function makeService() {
  const connectors = new FakeTable()
  const service = new PersonalBotService({
    ctx: {},
    rawConfig: {},
    bots: new FakeTable(),
    tasks: new FakeTable(),
    connectors,
    logger: null,
  })
  return { service, connectors }
}

async function mockGitHub() {
  const server = http.createServer((request, response) => {
    const authorized = request.headers.authorization === 'Bearer ghp_good'
    response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' })
    if (request.url === '/user') response.end(JSON.stringify(authorized ? { login: 'xixi' } : { message: 'Refused ' + request.headers.authorization }))
    else response.end(JSON.stringify([{ full_name: 'xixi/bot', private: false, description: null, open_issues_count: 1, updated_at: null }]))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) }
}

test('the list names every connector and carries no credential', () => {
  const { service } = makeService()
  const list = service.connectorsList()
  assert.deepEqual(list.map((connector) => [connector.id, connector.configured, connector.status]), [
    ['github', false, 'untested'], ['gitlab', false, 'untested'], ['feishu', false, 'untested'], ['wecom', false, 'untested'], ['email', false, 'untested'],
  ])
  assert.ok(list.every((connector) => connector.fields.length > 0 && connector.guide.zh.length > 0))
  assert.deepEqual(list[0].values, {})
})

test('saving stores the credentials, proves them, and keeps a blank secret', async () => {
  const api = await mockGitHub()
  try {
    const { service, connectors } = makeService()
    const saved = await service.connectorSave('github', { token: 'ghp_good', apiBase: api.base })
    assert.equal(saved.configured, true)
    assert.equal(saved.status, 'ok')
    assert.equal(saved.message, 'GitHub: xixi')
    // The view shows the non-secret values only.
    assert.deepEqual(saved.values, { apiBase: api.base })
    assert.equal(connectors.get('github').config.token, 'ghp_good')

    const kept = await service.connectorSave('github', { token: '', apiBase: api.base })
    assert.equal(kept.status, 'ok')
    assert.equal(connectors.get('github').config.token, 'ghp_good')

    const refused = await service.connectorSave('github', { token: 'ghp_bad', apiBase: api.base })
    assert.equal(refused.status, 'error')
    assert.equal(refused.message, 'Bad credentials')

    // Without a stored secret a blank one cannot be kept.
    await service.connectorRemove('github')
    await assert.rejects(() => service.connectorSave('github', { token: '' }), /token is required/)
    await assert.rejects(() => service.connectorSave('nope', {}), /unknown connector/)
  } finally {
    await api.close()
  }
})

test('a connector operation runs with the stored credentials and needs them', async () => {
  const api = await mockGitHub()
  try {
    const { service } = makeService()
    await assert.rejects(() => service.connectorCall('github', 'list_repositories', {}), /not configured/)
    await assert.rejects(() => service.connectorTest('github'), /not configured/)
    await service.connectorSave('github', { token: 'ghp_good', apiBase: api.base })
    assert.deepEqual(await service.connectorCall('github', 'list_repositories', {}), [
      { full_name: 'xixi/bot', private: false, description: null, open_issues: 1, updated_at: null },
    ])
    await assert.rejects(() => service.connectorCall('github', 'nope', {}), /unknown operation/)
    assert.equal((await service.connectorTest('github')).status, 'ok')
    const removed = await service.connectorRemove('github')
    assert.equal(removed.configured, false)
    assert.deepEqual(removed.values, {})
  } finally {
    await api.close()
  }
})

test('connector failures never retain or replay provider errors containing credentials', async () => {
  const api = await mockGitHub()
  try {
    const { service, connectors } = makeService()
    const config = { apiBase: api.base, token: 'sensitive-test-token' }
    await connectors.put('github', { config, status: 'error', message: 'Old error ' + config.token })
    assert.ok(!JSON.stringify(service.connectorsList()).includes(config.token))
    assert.equal((await service.connectorTest('github')).status, 'error')
    assert.ok(!connectors.get('github').message.includes(config.token))
    assert.ok(!JSON.stringify(service.connectorsList()).includes(config.token))
    await assert.rejects(service.connectorCall('github', 'list_repositories', {}), { message: 'Bad credentials' })
  } finally {
    await api.close()
  }
})

test('a late test cannot undo removal, and a rejected replacement keeps the working account', async () => {
  const api = await mockGitHub()
  try {
    const { service, connectors } = makeService()
    await service.connectorSave('github', { token: 'ghp_good', apiBase: api.base })
    await service.connectorSave('github', { token: 'ghp_bad', apiBase: api.base })
    assert.equal(connectors.get('github').config.token, 'ghp_good')
    await assert.rejects(service.connectorSave('github', { token: '', apiBase: api.base + '/changed' }), /Re-enter/)
    const checking = service.connectorTest('github')
    await service.connectorRemove('github')
    await checking
    assert.equal(connectors.get('github'), null)
  } finally {
    await api.close()
  }
})
