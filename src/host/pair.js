import { execFile } from 'node:child_process'
import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { cloudSchema, sshArgs, sshRequest } from './cloud.js'

const execute = promisify(execFile)
const identity = 'dsh-xixi-bot_ed25519'
const askpass = fileURLToPath(new URL('./ssh-askpass.sh', import.meta.url))
let pending = false

// Pairing is initiated only by an explicit owner action. Passwords are
// collected by a native OpenSSH helper on the host, never by the Web client.
export async function pairComputer(input, signal) {
  const target = cloudSchema.parse({ ...input, key: identity })
  if (pending) throw new Error('AUTH')
  pending = true
  try {
    const key = join(homedir(), '.ssh', identity)
    await mkdir(join(homedir(), '.ssh'), { recursive: true, mode: 0o700 })
    const exists = await stat(key).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!exists) await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'dsh-xixi-bot', '-f', key], { timeout: 8000, signal })
    const { stdout } = await execute('ssh-keygen', ['-y', '-P', '', '-f', key], { timeout: 5000, signal })
    const publicKey = stdout.trim().split(/\s+/).slice(0, 2).join(' ')
    if (!/^ssh-ed25519 [a-zA-Z0-9+/]+=*$/.test(publicKey)) throw new Error('AUTH')
    try {
      return await sshRequest(target, { type: 'probe' }, signal)
    } catch (error) {
      if (error.message !== 'AUTH') throw error
    }
    const args = sshArgs(target).slice(0, -2).filter(s => s !== '-oBatchMode=yes')
    args.splice(0, 0, '-oNumberOfPasswordPrompts=1', '-oPreferredAuthentications=publickey,password', '-oIdentitiesOnly=no')
    const line = 'restrict ' + publicKey + ' dsh-xixi-bot'
    const install = "set -eu; test \"$(id -u)\" != 0; umask 077; cd \"$HOME\"; mkdir -p .ssh; " +
      "test ! -L .ssh; test ! -L .ssh/authorized_keys; touch .ssh/authorized_keys; chmod 700 .ssh; chmod 600 .ssh/authorized_keys; " +
      "grep -Fqx '" + line + "' .ssh/authorized_keys || printf '\\n%s\\n' '" + line + "' >> .ssh/authorized_keys"
    const env = { ...process.env, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0' }
    if (process.platform === 'darwin') env.SSH_ASKPASS = askpass
    await execute('ssh', [...args, install], { signal, env, timeout: 95000, maxBuffer: 4096 })
      .catch(() => { throw new Error('AUTH') })
    return await sshRequest(target, { type: 'probe' }, signal)
  } finally { pending = false }
}
