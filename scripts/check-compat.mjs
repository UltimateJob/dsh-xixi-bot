#!/usr/bin/env node
// Run against installed DSH CLI launchers. Uses a fresh Web profile for
// each version. No account, external model, or existing DSH profile is used.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'
import { loginAndFetchHtml, parseBootGraph } from './dev-verify-web.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const execute = promisify(execFile)

async function smoke(cli, previous, channel) {
  const home = await mkdtemp(join(tmpdir(), 'xixi-compat-'))
  const options = { cwd: home, env: { PATH: process.env.PATH, HOME: home, DSH_HOME: home } }
  let web
  async function stop() {
    if (web?.pid && web.exitCode === null && !web.signalCode) {
      const stopped = once(web, 'close')
      const timeout = setTimeout(() => web.kill('SIGKILL'), 5000)
      web.kill('SIGTERM')
      await stopped
      clearTimeout(timeout)
    }
  }
  async function start() {
    web = spawn(cli, ['web', '--no-open', '--port', '0'], options)
    let output = ''
    for (const stream of [web.stdout, web.stderr]) stream.on('data', chunk => { output += chunk })
    let launch
    for (let tick = 0; tick < 300 && !launch && web.exitCode === null; tick++) {
      await wait(100)
      launch = stripVTControlCharacters(output).match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/\?token=\S+/)?.[0]
    }
    assert.ok(launch, 'DSH Web did not publish a local launch URL')
    const { html, cookieHeader } = await loginAndFetchHtml(launch)
    const entry = parseBootGraph(html).entries.find(item => item.id === 'dsh-xixi-bot')
    assert.ok(entry, 'Xixi missing from client graph')
    const { origin } = new URL(launch)
    async function request(path, change, expected = 200) {
      const url = new URL(path, origin)
      assert.equal(url.origin, origin)
      const response = await fetch(url, {
        method: change ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { cookie: cookieHeader, origin, 'content-type': 'application/json' },
        body: change ? JSON.stringify(change) : undefined,
      })
      assert.equal(response.status, expected, path)
      return response
    }
    assert.ok((await (await request(entry.url)).text()).includes('我的汐汐'), 'Unexpected client bundle')
    const api = async (path, change, expected) => (await request('/api/personal-bot/' + path, change, expected)).json()
    return api
  }
  try {
    const version = (await execute(cli, ['--version'], options)).stdout.trim()
    console.log('Testing DSH', version)
    if (channel) {
      // Exercise the installation commands users see, independently of the
      // checkout being tested. A newly released DSH can break a stable plugin.
      const [plugin] = JSON.parse(await readFile(join(root, 'index.json'), 'utf8')).plugins
      const release = plugin.versions[0].version
      assert.equal(plugin.name, 'dsh-xixi-bot')
      assert.match(release, /^\d+\.\d+\.\d+$/)
      const args = channel === 'npm'
        ? ['dsh-xixi-bot@' + release, '--registry=https://registry.npmjs.org/']
        : ['git+https://github.com/UltimateJob/dsh-xixi-bot.git#v' + release]
      console.log('Installing published', channel, release)
      await execute(cli, ['plugin', '--profile', 'web', 'add', ...args], { ...options, timeout: 150000 })
      const manifest = JSON.parse(await readFile(join(home, 'profiles/web/node_modules/dsh-xixi-bot/package.json'), 'utf8'))
      assert.equal(manifest.name, plugin.name)
      assert.equal(manifest.version, release)
      const api = await start()
      assert.equal((await api('bot')).state, 'none')
      const first = await api('bot/ensure', {})
      assert.equal(first.state, 'ready')
      assert.ok(first.bot.sessionId)
      await stop()
      const next = await start()
      const reopened = await next('bot/ensure', {})
      assert.equal(reopened.created, false)
      assert.equal(reopened.bot.sessionId, first.bot.sessionId)
      console.log('Passed published', channel, 'installation, first open and restart')
      return
    }
    const source = process.env.XIXI_TEST_PACKAGE || 'link:' + root
    if (previous) {
      await execute(cli, ['plugin', '--profile', 'web', 'add', resolve(previous)], { ...options, timeout: 120000 })
      const old = await start()
      const bot = await old('bot/ensure', {})
      assert.equal(bot.state, 'ready')
      await old('personal', { action: 'preferences', text: 'Keep my workspace' })
      await old('personal', { action: 'remember', text: 'Keep this note' })
      await old('personal', { action: 'autoMemory', value: false })
      await old('personal', { action: 'takeover', value: true })
      const before = await old('personal', { action: 'propose', text: 'Weekly review', repeat: 'weekly',
        at: new Date(Date.now() + 86400000).toISOString() })
      assert.equal(before.projects, undefined)
      await stop()
      await execute(cli, ['plugin', '--profile', 'web', 'add', source], { ...options, timeout: 120000 })
      const next = await start()
      const restored = await next('bot/ensure', {})
      assert.equal(restored.created, false)
      assert.equal(restored.bot.sessionId, bot.bot.sessionId)
      const after = await next('personal')
      assert.deepEqual(after.projects, [])
      assert.equal(after.preferences, 'Keep my workspace')
      assert.equal(after.autoMemory, false)
      assert.equal(after.takeover, true)
      assert.equal(after.memories[0].text, 'Keep this note')
      assert.equal(after.plans[0].id, before.plans[0].id)
      assert.equal(after.plans[0].enabled, false)
      assert.equal(after.plans[0].due, before.plans[0].due)
      console.log('Passed in-place upgrade with session, draft, memory, preferences and takeover retained')
      return
    }
    await execute(cli, ['plugin', '--profile', 'web', 'add', source], { ...options, timeout: 120000 })
    let api = await start()
    assert.equal((await api('bot')).state, 'none')
    assert.ok((await api('status')).ok)
    const emptyNotices = { ok: true, tasks: [], plans: [], approvals: [] }
    assert.deepEqual(await api('notices'), emptyNotices)
    assert.ok(Array.isArray((await api('connectors')).connectors))
    const starts = await Promise.all(Array.from({ length: 8 }, () => api('bot/ensure', {})))
    const bot = starts[0]
    assert.ok(starts.every(result => result.state === 'ready' && result.bot.sessionId === bot.bot.sessionId))
    assert.equal(bot.state, 'ready', bot.code)
    assert.equal(bot.created, true)
    assert.equal((await api('bot/ensure', {})).bot.sessionId, bot.bot.sessionId)
    assert.equal((await api('bot')).state, 'ready')
    const initial = await api('personal')
    const prefs = { action: 'preferences', text: 'compatibility test', preferencesRevision: initial.preferencesRevision }
    await api('personal', prefs)
    await api('personal', { ...prefs, text: 'stale window' }, 400)
    await api('personal', prefs)
    const panel = await api('personal')
    assert.deepEqual(panel.projects, [])
    assert.equal(panel.preferences, 'compatibility test')
    assert.deepEqual(panel.cloudSetup, { draft: null, job: null })
    const note = { action: 'remember', requestId: crypto.randomUUID(), text: 'A temporary preference' }
    const memory = await api('personal', note)
    assert.equal(memory.memories[0].text, note.text)
    assert.equal(memory.memories[0].id, note.requestId)
    assert.ok(panel.tools?.files && panel.tools?.shell, 'Bot tools unavailable')
    assert.equal(panel.runtime?.cloud, true, 'Cloud tool missing in this session')
    assert.equal(panel.runtime?.todos, true, 'Checklist missing in this session')
    assert.equal(panel.runtime?.present, true, 'Deliverables missing in this session')
    assert.equal(panel.runtime?.capabilities, true, 'Capability discovery missing in this session')
    assert.equal(panel.memoryStatus?.phase, 'idle', 'Unexpected automatic memory state')
    const create = { action: 'create', text: 'Schedule compatibility test', repeat: 'daily',
      at: new Date(Date.now() + 3600000).toISOString(), requestId: crypto.randomUUID() }
    await api('personal', create)
    const retry = await api('personal', create)
    assert.equal(retry.plans.length, 1)
    const [plan] = retry.plans
    const paused = await api('personal', { action: 'enable', id: plan.id, revision: plan.revision, value: false })
    const updated = await api('personal', { action: 'reschedule', id: plan.id, revision: paused.plans[0].revision,
      at: create.at, text: 'Updated schedule', repeat: 'weekly' })
    assert.equal(updated.plans[0].enabled, false)
    assert.equal(updated.plans[0].repeat, 'weekly')
    assert.equal(updated.plans[0].text, 'Updated schedule')
    // Configuration only. No SSH endpoint, key or network access is needed.
    const target = { user: 'test', host: 'test.invalid', port: 22, key: 'unused' }
    const first = await api('personal', { action: 'cloud', target })
    assert.ok(first.cloudSession)
    await api('personal', { action: 'autoMemory', value: false })
    await api('personal', { action: 'takeover', value: true, cloudSession: first.cloudSession })
    // Restart the actual Web host, reauthenticate, and inspect durable state
    // before changing it. A second ensure on a running host is insufficient.
    await stop()
    api = await start()
    const restored = await api('bot/ensure', {})
    assert.equal(restored.created, false)
    assert.equal(restored.bot.sessionId, bot.bot.sessionId)
    const after = await api('personal')
    assert.deepEqual(await api('notices'), emptyNotices)
    assert.deepEqual(after.memories, memory.memories)
    assert.equal(after.memoryStatus.phase, 'paused')
    assert.equal(after.preferences, panel.preferences)
    assert.deepEqual(after.plans, updated.plans)
    assert.equal(after.cloudSession, first.cloudSession)
    assert.equal(after.takeover, true)
    const release = await api('personal', { action: 'takeover', value: false, cloudSession: after.cloudSession })
    assert.ok(release.cloudControl)
    const claimed = await api('personal', { action: 'takeover', value: true,
      cloudSession: release.cloudSession, cloudControl: release.cloudControl })
    assert.equal(claimed.takeover, true)
    const oldKey = await api('cloud', { type: 'key', key: 'Tab', ownerWindow: '1', cloudSession: after.cloudSession })
    assert.deepEqual(oldKey, { ok: false, code: 'TAKEOVER' })
    const replay = await api('personal', note)
    assert.deepEqual(replay.memories, memory.memories)
    await api('personal', { action: 'forget', id: note.requestId, updatedAt: memory.memories[0].updatedAt })
    const empty = await api('personal')
    assert.equal(empty.memories.length, 0)
    const saved = await api('personal', { action: 'remember', text: 'Temporary note', memoryRevision: empty.memoryRevision })
    assert.equal(saved.memories.length, 1)
    const cleared = await api('personal', { action: 'clearMemories', memoryRevision: saved.memoryRevision })
    assert.ok(cleared.memoryRevision > saved.memoryRevision)
    assert.deepEqual(cleared.memories, [])
    assert.equal(cleared.recentMemory, undefined)
    assert.deepEqual(cleared.plans, updated.plans)
    assert.equal(cleared.preferences, panel.preferences)
    assert.equal(cleared.cloudSession, first.cloudSession)
    assert.equal(cleared.takeover, true)
    assert.equal(cleared.autoMemory, false)
    const removed = await api('personal', { action: 'remove', id: plan.id, revision: updated.plans[0].revision })
    assert.equal(removed.plans.length, 0)
    // Simulate an older tab replaying the original POST after a disconnection.
    await stop()
    api = await start()
    await api('personal', create, 400)
    await api('personal', note, 400)
    const erased = await api('personal')
    assert.deepEqual(erased.plans, [])
    assert.deepEqual(erased.memories, [])
    assert.equal(erased.preferences, prefs.text)
    assert.equal(erased.retiredPlans, undefined)
    assert.equal(erased.retiredNotes, undefined)
    console.log('Passed concurrent first open, conflicting preferences and delayed POST after deletion and restart')
    const next = await api('personal', { action: 'cloud', target, cloudSession: first.cloudSession })
    assert.notEqual(next.cloudSession, first.cloudSession)
    const stale = await api('cloud', { type: 'key', key: 'Tab', cloudSession: first.cloudSession })
    assert.deepEqual(stale, { ok: false, code: 'CHANGED' })
    const disconnected = await api('personal', { action: 'cloud', target: null, cloudSession: next.cloudSession })
    assert.equal(disconnected.cloud, null)
    console.log('Passed Web, tool visibility, process restart, session identity, memory, schedule and cloud checks')
  } finally {
    await stop()
    await rm(home, { recursive: true, force: true })
  }
}

const launchers = process.argv.slice(2)
const published = launchers[0] === '--published'
if (published) launchers.shift()
if (!launchers.length && !process.env.NODE_TEST_CONTEXT) console.log('Usage: node scripts/check-compat.mjs [--published] /path/to/dsh [/other/dsh ...]')
for (const path of launchers) {
  if (published) {
    for (const channel of ['npm', 'git']) await smoke(resolve(path), null, channel)
    continue
  }
  await smoke(resolve(path))
  if (process.env.XIXI_UPGRADE_FROM) await smoke(resolve(path), process.env.XIXI_UPGRADE_FROM)
}
