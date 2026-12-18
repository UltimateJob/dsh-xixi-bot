import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { cloudSchema, sshRequest } from './cloud.js'

const execute = promisify(execFile)
const identity = 'dsh-xixi-bot_ed25519'
const installer = readFileSync(new URL('../../scripts/provision-ubuntu.sh', import.meta.url))
const helper = fileURLToPath(new URL('./askpass.cjs', import.meta.url))
const exitCodes = { 2: 'INVALID', 3: 'ACCOUNT', 4: 'SYSTEM', 5: 'APT', 6: 'BROWSER', 7: 'KEY', 8: 'BUSY', 9: 'SUDO' }
const codes = new Set([...Object.values(exitCodes), 'AUTH', 'HOST_KEY', 'OFFLINE', 'DESKTOP', 'TIMEOUT'])
const fail = code => { throw new Error(code) }

export function setupAllowed(headers) {
  if (headers.get('x-xixi-pair') !== 'owner') return false
  try {
    const origin = new URL(headers.get('origin'))
    const host = headers.get('host')
    if (!host || host !== origin.host) return false
    return origin.protocol === 'https:' || (origin.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
  } catch { return false }
}

function endpoint(address, user) {
  if (typeof address !== 'string' || typeof user !== 'string') fail('INVALID')
  const parts = /^(?:ssh:\/\/)?([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/.exec(address.trim())
  if (!parts || !/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) fail('INVALID')
  const target = cloudSchema.safeParse({ host: parts[1], port: Number(parts[2] ?? 22),
    user: user === 'root' ? 'dsh-xixi' : user, key: identity })
  if (!target.success) fail('INVALID')
  return target.data
}

async function publicKey(signal) {
  const folder = join(homedir(), '.ssh')
  const file = join(folder, identity)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const exists = await stat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!exists) await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'dsh-xixi-bot', '-f', file],
    { timeout: 8000, signal })
  const { stdout } = await execute('ssh-keygen', ['-y', '-P', '', '-f', file], { timeout: 5000, signal })
  const key = stdout.trim().split(/\s+/).slice(0, 2).join(' ')
  if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(key)) fail('KEY')
  return key
}

// An executable wrapper is created in a private directory because npm can
// strip executable bits. The socket relays only one OpenSSH password prompt.
async function withAskpass(signal, answer, run) {
  const dir = await mkdtemp('/tmp/xixi-')
  const socket = join(dir, 'prompt')
  const wrapper = join(dir, 'ask')
  const clients = new Set()
  const server = createServer(client => {
    clients.add(client)
    client.on('error', () => {})
    client.on('close', () => clients.delete(client))
    let text = ''
    client.setEncoding('utf8').on('data', async chunk => {
      text += chunk
      if (text.length > 8192) return client.destroy()
      if (!text.includes('\n')) return
      client.pause()
      try {
        const reply = await answer(JSON.parse(text))
        signal.throwIfAborted()
        client.end(reply + '\n')
      } catch { client.destroy() }
    })
  })
  try {
    await writeFile(wrapper, '#!/bin/sh\nexec "$XIXI_NODE" "$XIXI_HELPER" "$1"\n', { mode: 0o700 })
    await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve))
    signal.throwIfAborted()
    return await run({ ...process.env, SSH_ASKPASS_REQUIRE: 'force', SSH_ASKPASS: wrapper,
      DISPLAY: ':0', ELECTRON_RUN_AS_NODE: '1', XIXI_NODE: process.execPath,
      XIXI_SOCKET: socket, XIXI_HELPER: helper, LC_ALL: 'C' })
  } finally {
    for (const client of clients) client.destroy()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}

async function install(target, login, secret, job, signal, verify) {
  if (process.platform === 'win32') fail('SYSTEM')
  const key = await publicKey(signal).catch(() => fail('KEY'))
  const args = ['-F', '/dev/null', '-T', '-oStrictHostKeyChecking=ask', '-oFingerprintHash=sha256',
    '-oClearAllForwardings=yes', '-oForwardAgent=no', '-oForwardX11=no', '-oNumberOfPasswordPrompts=1',
    '-oPreferredAuthentications=password', '-oConnectTimeout=12', '-oServerAliveInterval=15',
    '-p', String(target.port), '--', login + '@' + target.host]
  // All three interpolated tokens are restricted to closed character sets.
  // sudo reads one line on the encrypted stdin channel. The installer has
  // separate stdin, including when sudo is configured with NOPASSWD.
  const params = "'" + key + "' '" + target.user + "'"
  const admin = login === 'root'
  args.push(admin ? '/bin/sh -s -- ' + params :
    "sudo -k -S -p '' /bin/sh -c 'printf %s \"$1\" | base64 -d | /bin/sh -s -- \"$2\" \"$3\"' sh '" +
    installer.toString('base64') + "' " + params)
  let answered = false
  const answer = async prompt => {
    if (answered || typeof prompt !== 'string') fail('AUTH')
    const fingerprint = prompt.match(/SHA256:[A-Za-z0-9+/]{43}(?![A-Za-z0-9+\/])/)?.[0]
    if (fingerprint && prompt.includes('continue connecting')) {
      await verify(fingerprint)
      return 'yes'
    }
    if (!/password:\s*$/i.test(prompt)) fail('AUTH')
    answered = true
    job.stage = 'install'
    const password = secret.value
    secret.value = ''
    return password
  }
  return withAskpass(signal, answer, env => new Promise((resolve, reject) => {
    const child = spawn('ssh', args, { env, signal })
    let error = '', last = ''
    child.stdout.setEncoding('utf8').on('data', chunk => {
      last = (last + chunk).slice(-8192)
      for (const match of last.matchAll(/XIXI_STAGE:(packages|browser|key)\r?\n/g)) job.stage = match[1]
      last = last.slice(last.lastIndexOf('\n') + 1)
    })
    child.stderr.setEncoding('utf8').on('data', chunk => { error = (error + chunk).slice(-4096) })
    child.once('error', () => reject(new Error('OFFLINE')))
    child.once('close', status => {
      if (status === 0) return resolve()
      const code = /host key verification failed|identification has changed/i.test(error) ? 'HOST_KEY'
        : status === 255 && /permission denied/i.test(error) ? 'AUTH'
          : !admin && status === 1 ? 'SUDO' : exitCodes[status] ?? 'OFFLINE'
      reject(new Error(code))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(admin ? installer : secret.value + '\n')
  }))
}

// The bot can prepare a draft only. A signed-in owner supplies the password
// and confirms first-use fingerprints out of band. No credentials, remote
// output or model-provided instructions are part of the observable job.
export class CloudSetup {
  constructor(agenda, interrupt, provision = install, connect = sshRequest) {
    this.agenda = agenda
    this.interrupt = interrupt
    this.provision = provision
    this.connect = connect
  }

  view() {
    if (this.draft && Date.now() > this.expires) this.draft = null
    return { draft: this.draft ?? null, job: this.job ? { ...this.job } : null }
  }

  suggest({ address = '', user = '', ...rest }) {
    if (this.stop || typeof address !== 'string' || typeof user !== 'string' || Object.keys(rest).some(key => key !== 'type')) fail('INVALID')
    endpoint(address || 'example.org', user || 'root')
    this.draft = { id: randomUUID(), address, user }
    this.expires = Date.now() + 900000
    return { setup: 'awaiting_owner', instruction: 'The owner must enter their password in the cloud panel only.' }
  }

  cancel() {
    this.stop?.abort()
    this.stop = this.job = this.draft = this.approve = null
  }

  owner(input) {
    if (input.type === 'cancel') {
      if (!input.id || (input.id !== this.job?.id && input.id !== this.draft?.id)) fail('INVALID')
      this.cancel()
    } else if (input.type === 'trust') {
      if (!this.approve || input.id !== this.job.id || input.fingerprint !== this.job.fingerprint) fail('INVALID')
      this.approve()
    } else if (input.type === 'pair') {
      if (this.stop) fail('BUSY')
      const { address, user, password } = input
      const target = endpoint(address, user)
      if (typeof password !== 'string' || !password || /[\r\n\0]/.test(password) || Buffer.byteLength(password) > 512) fail('INVALID')
      this.stop = new AbortController()
      this.draft = null
      this.job = { id: randomUUID(), address, user, stage: 'connect' }
      this.pending = this.start(target, { value: password }, this.job, this.stop.signal)
    } else fail('INVALID')
    return { ok: true }
  }

  async start(target, secret, job, signal) {
    const controller = this.stop
    const timeout = setTimeout(() => controller.abort(), 20 * 60000)
    timeout.unref()
    const verify = fingerprint => new Promise((resolve, reject) => {
      signal.throwIfAborted()
      job.stage = 'trust'
      job.fingerprint = fingerprint
      const limit = setTimeout(() => reject(new Error('TIMEOUT')), 90000)
      const cancel = () => { clearTimeout(limit); reject(new Error('TIMEOUT')) }
      signal.addEventListener('abort', cancel, { once: true })
      this.approve = () => {
        clearTimeout(limit)
        signal.removeEventListener('abort', cancel)
        delete job.fingerprint
        job.stage = 'connect'
        this.approve = null
        resolve()
      }
      limit.unref()
    }).catch(error => { controller.abort(); throw error })
    try {
      await this.provision(target, job.user, secret, job, signal, verify)
      secret.value = ''
      signal.throwIfAborted()
      job.stage = 'verify'
      const result = await this.connect(target, { type: 'probe' }, signal)
      if (result.missing?.length) fail('DESKTOP')
      const frame = await this.connect(target, { type: 'start' }, signal)
      if (!frame.image) fail('DESKTOP')
      await this.agenda.change(state => {
        signal.throwIfAborted()
        state.cloud = target
        state.cloudSession = randomUUID()
      })
      this.interrupt()
      job.stage = 'done'
    } catch (error) {
      job.stage = 'error'
      delete job.fingerprint
      job.code = signal.aborted ? 'TIMEOUT' : codes.has(error.message) ? error.message : 'OFFLINE'
    } finally {
      secret.value = ''
      clearTimeout(timeout)
      if (job === this.job) this.stop = this.approve = null
      controller.abort()
    }
  }
}
