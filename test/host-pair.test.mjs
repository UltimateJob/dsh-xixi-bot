import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { CloudSetup, setupAllowed } from '../src/host/pair.js'
import { PersonalBotService } from '../src/host/service.js'
import { apply } from '../tools.js'

const execute = promisify(execFile)
const self = fileURLToPath(import.meta.url)
const address = 'ssh://pair.example.test:2209'
const fingerprint = 'SHA256:' + 'A'.repeat(43)
const digest = value => createHash('sha256').update(value).digest('hex')

function fixture(provision, connect) {
  const state = { cloud: null }
  let interrupted = 0
  const setup = new CloudSetup({ change: async edit => edit(state) }, () => interrupted++, provision, connect)
  return { setup, state, interrupted: () => interrupted }
}

// PATH in the subprocess consists solely of this mock and a real ssh-keygen.
// No real ssh, shell evaluation of installer arguments or network is used.
async function fakeSSH(args) {
  const env = process.env
  let stdin = ''
  for await (const chunk of process.stdin) stdin += chunk
  assert.ok(args.includes('-oClearAllForwardings=yes'))
  assert.ok(args.includes('-oForwardAgent=no'))
  assert.ok(args.includes('-oForwardX11=no'))
  assert.equal(args[args.indexOf('-p') + 1], '2209')
  const dest = args[args.indexOf('--') + 1]
  if (args.includes('-oBatchMode=yes')) {
    assert.ok(args.includes('-oStrictHostKeyChecking=yes'))
    assert.equal(args[args.indexOf('-i') + 1], join(env.HOME, '.ssh', 'dsh-xixi-bot_ed25519'))
    assert.equal(dest, (env.LOGIN === 'root' ? 'dsh-xixi' : env.LOGIN) + '@pair.example.test')
    assert.equal(env.SSH_ASKPASS, undefined)
    const { type } = JSON.parse(Buffer.from(stdin.match(/^payload = '([^']+)'/)[1], 'base64'))
    assert.ok(type === 'probe' || type === 'start')
    process.stdout.write(JSON.stringify({ ok: true, missing: [], ...(type === 'start' ? { image: 'aGk=' } : {}) }))
    return
  }

  assert.ok(args.includes('-oStrictHostKeyChecking=ask'))
  assert.ok(args.includes('-oNumberOfPasswordPrompts=1'))
  assert.equal(dest, env.LOGIN + '@pair.example.test')
  assert.equal(env.SSH_ASKPASS_REQUIRE, 'force')
  assert.equal(statSync(env.SSH_ASKPASS).mode & 0o077, 0)
  writeFileSync(join(env.HOME, 'socket-path'), env.XIXI_SOCKET)
  const ask = async prompt => (await execute(env.SSH_ASKPASS, [prompt], { timeout: 12000 })).stdout
  if (env.LOGIN === 'root') {
    const reply = await ask("The authenticity of host can't be established.\nED25519 key fingerprint is " +
      fingerprint + '.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ')
    assert.equal(reply, 'yes\n')
  }
  const prompt = dest + "'s password: "
  const answer = await ask(prompt)
  assert.equal(digest(answer), env.EXPECTED_HASH)
  const password = answer.slice(0, -1)
  assert.ok(!JSON.stringify([args, env]).includes(password))
  assert.ok(!readFileSync(env.SSH_ASKPASS, 'utf8').includes(password))
  assert.equal(await ask(prompt).catch(() => ''), '')

  const installer = readFileSync(new URL('../scripts/provision-ubuntu.sh', import.meta.url), 'utf8')
  const pub = readFileSync(join(env.HOME, '.ssh', 'dsh-xixi-bot_ed25519.pub'), 'utf8').split(' ').slice(0, 2).join(' ')
  assert.ok(args.at(-1).includes(pub))
  if (env.LOGIN === 'root') {
    assert.equal(stdin, installer)
    assert.ok(args.at(-1).endsWith("'dsh-xixi'"))
  } else {
    assert.ok(stdin === answer)
    assert.ok(args.at(-1).startsWith('sudo -k -S '))
    assert.ok(args.at(-1).includes(Buffer.from(installer).toString('base64')))
  }
  if (env.MODE === 'denied') {
    process.stderr.write('Permission denied ' + password)
    process.exitCode = 255
    return
  }
  // Write progress in fragments, interleaved with untrusted server output.
  process.stdout.write('untrusted ' + password + '\nXIXI_STA')
  await sleep(5)
  process.stdout.write('GE:packages\n')
  while (!existsSync(join(env.HOME, 'release'))) await sleep(15)
  process.stdout.write('XIXI_STAGE:browser\nXIXI_STAGE:key\n')
}

async function isolatedPair() {
  assert.equal(homedir(), process.env.HOME)
  assert.equal(process.env.PATH, homedir())
  const { setup, state, interrupted } = fixture()
  const password = randomUUID() + " '$! 雪"
  process.env.EXPECTED_HASH = digest(password + '\n')
  const start = user => {
    process.env.LOGIN = user
    assert.deepEqual(setup.owner({ type: 'pair', address, user, password }), { ok: true })
  }
  const safe = () => assert.ok(!JSON.stringify([setup.view(), state]).includes(password))
  const wait = async stage => {
    for (let i = 0; i < 500; i++) {
      safe()
      const { job } = setup.view()
      if (job.stage === stage) return job
      if (job.stage === 'error') assert.fail('Unexpected job failure ' + job.code)
      await sleep(15)
    }
    assert.fail('Did not reach ' + stage)
  }
  start('root')
  try {
    const { id, fingerprint: shown } = await wait('trust')
    assert.equal(shown, fingerprint)
    assert.equal(state.cloud, null)
    assert.throws(() => setup.owner({ type: 'trust', id: 'stale', fingerprint }), /INVALID/)
    assert.throws(() => setup.owner({ type: 'trust', id, fingerprint: 'other' }), /INVALID/)
    setup.owner({ type: 'trust', id, fingerprint })
    assert.throws(() => setup.owner({ type: 'trust', id, fingerprint }), /INVALID/)
    await wait('packages')
    writeFileSync(join(homedir(), 'release'), '')
    await setup.pending
    safe()
    assert.equal(setup.view().job.stage, 'done')
    assert.equal(interrupted(), 1)
    assert.deepEqual(state.cloud, { host: 'pair.example.test', user: 'dsh-xixi', port: 2209, key: 'dsh-xixi-bot_ed25519' })
    const key = join(homedir(), '.ssh', state.cloud.key)
    assert.equal(statSync(key).mode & 0o077, 0)
    const pub = readFileSync(key + '.pub', 'utf8')
    assert.match(pub, /^ssh-ed25519 /)
    assert.ok(!existsSync(readFileSync(join(homedir(), 'socket-path'), 'utf8')))

    start('operator')
    await setup.pending
    safe()
    assert.equal(setup.view().job.stage, 'done')
    assert.equal(state.cloud.user, 'operator')
    assert.equal(readFileSync(key + '.pub', 'utf8'), pub)

    process.env.MODE = 'denied'
    start('unavailable')
    await setup.pending
    safe()
    assert.equal(setup.view().job.code, 'AUTH')
    assert.equal(state.cloud.user, 'operator')
    assert.equal(interrupted(), 2)
    assert.ok(!existsSync(readFileSync(join(homedir(), 'socket-path'), 'utf8')))
  } finally {
    setup.cancel()
    await setup.pending
  }
}

if (process.argv[2] === 'fake-ssh') {
  await fakeSSH(process.argv.slice(3))
} else if (process.argv[2] === 'isolated') {
  await isolatedPair()
} else {
  test('pairing requires an owner request from a secure origin', () => {
    const allowed = (origin, host, owner = 'owner') => setupAllowed(new Headers({
      origin, host, 'x-xixi-pair': owner,
    }))
    assert.ok(allowed('http://localhost:3300', 'localhost:3300'))
    assert.ok(allowed('http://127.0.0.1', '127.0.0.1'))
    assert.ok(allowed('http://[::1]', '[::1]'))
    assert.ok(allowed('https://dsh.example.test', 'dsh.example.test'))
    assert.equal(allowed('http://dsh.example.test', 'dsh.example.test'), false)
    assert.equal(allowed('http://localhost.evil.test', 'localhost.evil.test'), false)
    assert.equal(allowed('https://other.example.test', 'dsh.example.test'), false)
    assert.equal(allowed('https://dsh.example.test', 'dsh.example.test', 'agent'), false)
    assert.equal(setupAllowed(new Headers({ 'x-xixi-pair': 'owner' })), false)
    assert.equal(setupAllowed(new Headers({ origin: 'https://example.org', 'x-xixi-pair': 'owner' })), false)
  })

  test('a bot can only suggest an expiring draft, never run arbitrary pairing parameters', () => {
    const { setup, state } = fixture(() => assert.fail('unexpected installer'))
    assert.equal(setup.suggest({ address, user: 'root' }).setup, 'awaiting_owner')
    const { draft } = setup.view()
    assert.deepEqual(Object.keys(draft).sort(), ['address', 'id', 'user'])
    for (const extra of [
      { password: 'private' }, { command: 'pwd' }, { port: 123 }, { key: '../key' }, { user: 'root;pwd' },
      { address: null }, { user: false }, { address: '-oProxyCommand=x' }, { address: 'host:65536' }, { address: 'user@host' },
      { address: 'host;pwd' }, { address: 'https://malformed.test/' },
    ]) assert.throws(() => setup.suggest({ address, user: 'root', ...extra }), /INVALID/)
    for (const password of ['', null, 'x\nmore', 'x\ry', 'x\0', 'x'.repeat(513)]) {
      assert.throws(() => setup.owner({ type: 'pair', address, user: 'root', password }), /INVALID/)
    }
    assert.equal(setup.pending, undefined)
    assert.equal(state.cloud, null)
    assert.deepEqual(setup.view().draft, draft)
    setup.expires = 0
    assert.equal(setup.view().draft, null)
  })

  test('only the registered bot can open setup, and status exposes neither the draft address nor owner controls', async () => {
    const service = new PersonalBotService({
      ctx: {}, bots: new Map([['default', { sessionId: 'bot' }]]),
      tasks: new Map(), connectors: new Map(), personal: new Map(),
    })
    const tools = new Map()
    apply({ personalBot: service, tools: { register: tool => tools.set(tool.name, tool.execute) } })
    const executeCloud = (input, id = 'bot') => tools.get('personal_bot_cloud')(input, {
      agent: { id, session: { id, header: { agentPreset: 'personal-bot' } } },
    })
    const input = { type: 'setup', address, user: 'root' }
    await assert.rejects(executeCloud(input, 'unrelated'))
    for (const change of [{ password: 'private' }, { command: 'pwd' }, { type: 'pair' }, { type: 'trust' }, { type: 'cancel' }]) {
      await assert.rejects(executeCloud({ ...input, ...change }))
    }
    assert.equal(service.cloudSetup.view().draft, null)
    assert.equal((await executeCloud(input)).setup, 'awaiting_owner')
    const status = await executeCloud({ type: 'status' })
    const { draft, job } = service.cloudSetup.view()
    assert.equal(job, null)
    assert.equal(draft.address, address)
    assert.equal(status.setup, 'awaiting_owner')
    assert.ok(!JSON.stringify(status).includes(address))
    assert.ok(!JSON.stringify(status).includes(draft.id))
    assert.equal(service.cloudSetup.pending, undefined)
  })

  test('concurrent or stale operations cannot replace a running setup and cancelled work cannot save', async () => {
    let secret, release
    const provision = async (_, __, value) => {
      secret = value
      await new Promise(resolve => { release = resolve })
    }
    const { setup, state, interrupted } = fixture(provision, () => assert.fail('unexpected verification'))
    const input = { type: 'pair', address, user: 'operator', password: 'private-example' }
    setup.owner(input)
    const { job } = setup.view()
    assert.throws(() => setup.owner(input), /BUSY/)
    assert.throws(() => setup.suggest({ address }), /INVALID|BUSY/)
    assert.throws(() => setup.owner({ type: 'cancel', id: 'other' }), /INVALID/)
    assert.equal(JSON.stringify(setup.view()).includes(input.password), false)
    setup.owner({ type: 'cancel', id: job.id })
    release()
    await setup.pending
    assert.equal(secret.value, '')
    assert.equal(state.cloud, null)
    assert.equal(interrupted(), 0)
    assert.deepEqual(setup.view(), { job: null, draft: null })
  })

  test('a failed installer, missing desktop or invalid first frame preserves the old target', async () => {
    for (const mode of ['installer', 'missing', 'frame']) {
      const { setup, state, interrupted } = fixture(
        async () => { if (mode === 'installer') throw new Error('untrusted remote output') },
        async () => ({ missing: mode === 'missing' ? ['xvfb'] : [] }),
      )
      state.cloud = { host: 'previous.example.test' }
      setup.owner({ type: 'pair', address, user: 'root', password: 'private-example' })
      await setup.pending
      const { job } = setup.view()
      assert.equal(job.stage, 'error')
      assert.equal(job.code, mode === 'installer' ? 'OFFLINE' : 'DESKTOP')
      assert.ok(!JSON.stringify(job).includes('untrusted remote output'))
      assert.equal(state.cloud.host, 'previous.example.test')
      assert.equal(interrupted(), 0)
    }
  })

  test('isolated OpenSSH flow generates and reuses a key, checks owner trust, and keeps secrets off argv and job state',
    { skip: process.platform === 'win32' || !existsSync('/usr/bin/ssh-keygen'), timeout: 30000 }, async t => {
      const home = await mkdtemp(join(tmpdir(), 'xixi-pair-test-'))
      try {
        // Restricted runners can forbid even a local Unix-domain socket.
        // Detect that capability independently before invoking the installer.
        const socket = createServer()
        try {
          await new Promise((resolve, reject) => socket.once('error', reject).listen(join(home, 'check'), resolve))
        } catch (error) {
          if (error.code === 'EPERM') return t.skip('Unix socket listening is disabled by the runner')
          throw error
        } finally { socket.close() }
        await symlink('/usr/bin/ssh-keygen', join(home, 'ssh-keygen'))
        await writeFile(join(home, 'ssh'), '#!/bin/sh\nexec "$PAIR_NODE" "$PAIR_TEST" fake-ssh "$@"\n', { mode: 0o700 })
        const { stdout, stderr } = await execute(process.execPath, [self, 'isolated'], {
          cwd: home, env: { HOME: home, PATH: home, PAIR_NODE: process.execPath, PAIR_TEST: self }, timeout: 25000,
        })
        assert.equal(stdout + stderr, '')
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    })
}
