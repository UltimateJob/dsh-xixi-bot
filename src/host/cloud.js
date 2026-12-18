import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { createDesktopSession } from './desktop.js'

const bridge = readFileSync(new URL('./desktop-bridge.py', import.meta.url), 'utf8')
const homePage = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
  .replace('ICON_DATA', readFileSync(new URL('../../icon.png', import.meta.url)).toString('base64'))
const attribution = readFileSync(new URL('../../assets/xixi/LICENSE-YunYueSama.txt', import.meta.url), 'utf8')
  + '\nDSH Xixi Bot uses a cropped and resized derivative.\n'
export const cloudSchema = z.object({
  host: z.string().trim().max(253).regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/),
  port: z.number().int().min(1).max(65535),
  user: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/).refine(value => value !== 'root'),
  key: z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,100}$/),
}).strict()

const point = { x: z.number().int().min(0).max(1279), y: z.number().int().min(0).max(799) }
const operation = z.discriminatedUnion('type', [
  z.object({ type: z.literal('probe') }),
  z.object({ type: z.literal('start') }),
  z.object({ type: z.literal('launch'), app: z.enum(['browser', 'files', 'terminal']) }),
  z.object({ type: z.literal('observe') }),
  z.object({ type: z.literal('run'), command: z.string().trim().min(1).max(4000) }),
  z.object({ type: z.literal('click'), ...point }),
  z.object({ type: z.literal('double_click'), ...point }),
  z.object({ type: z.literal('right_click'), ...point }),
  z.object({ type: z.literal('type'), text: z.string().min(1).max(2000).refine(value => !value.includes('\0')) }),
  z.object({ type: z.literal('key'), key: z.string().regex(/^(?:(?:ctrl|alt|shift|super)\+){0,3}[A-Za-z0-9_]{1,24}$/) }),
  z.object({ type: z.literal('scroll'), delta: z.number().int().min(-10).max(10).refine(value => value !== 0),
    x: point.x.optional(), y: point.y.optional() }),
]).refine(action => action.type !== 'scroll' || (action.x == null) === (action.y == null))

// The owner UI and legacy declarations use signed wheel deltas. New model
// calls use an explicit direction, so the model never needs to guess the sign.
function botAction(input) {
  if (input.type === 'check') return { type: 'check' }
  if (input.type !== 'scroll' || (input.direction === undefined && input.ticks === undefined)) return operation.parse(input)
  const { direction, ticks, x, y } = input
  if (input.delta !== undefined || !['up', 'down'].includes(direction) ||
      !Number.isInteger(ticks) || ticks < 1 || ticks > 10 || x === undefined || y === undefined) {
    throw new Error('INVALID_SCROLL')
  }
  return operation.parse({ type: 'scroll', x, y, delta: direction === 'down' ? ticks : -ticks })
}

export function sshArgs(target) {
  const { user, host, port, key } = cloudSchema.parse(target)
  return ['-F', process.platform === 'win32' ? 'NUL' : '/dev/null', '-T', '-oBatchMode=yes',
    '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', '-oForwardAgent=no', '-oForwardX11=no',
    '-oIdentitiesOnly=yes', '-oConnectTimeout=7', '-i', join(homedir(), '.ssh', key),
    '-p', String(port), '--', user + '@' + host, 'python3', '-']
}

// Input is data over stdin, never interpolated into a shell command.
// Normal desktop sessions use the saved identity, never the setup password.
export async function sshRequest(target, input, signal) {
  const args = sshArgs(target)
  if (input.type !== 'probe' && process.platform !== 'win32') {
    const id = createHash('sha256').update(JSON.stringify(args)).digest('hex').slice(0, 20)
    const socket = join(homedir(), '.ssh', 'xixi-' + id)
    if (Buffer.byteLength(socket) < 78) args.unshift('-oControlMaster=auto', '-oControlPersist=25s', '-oControlPath=' + socket)
  }
  const data = input.type === 'start' || input.app === 'browser' ? { ...input, homePage, attribution } : input
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64')
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = execFile('ssh', args, {
      timeout: input.type === 'run' ? 38000 : 16000, maxBuffer: 3_000_000, signal, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        const reason = /host key verification failed|host identification has changed/i.test(stderr) ? 'HOST_KEY'
          : /Permission denied/i.test(stderr) ? 'AUTH' : 'OFFLINE'
        reject(new Error(reason))
        return
      }
      try {
        const result = JSON.parse(stdout)
        if (!result.ok) return reject(new Error('DESKTOP'))
        resolve(result)
      } catch { reject(new Error('OFFLINE')) }
    })
    child.stdin.on('error', () => {}) // The exit handler reports early disconnects.
    child.stdin.end("payload = '" + encoded + "'\n" + bridge)
  })
}

export class CloudComputer {
  constructor(agenda, confirmations, run = sshRequest) {
    this.agenda = agenda
    this.confirmations = confirmations
    this.run = run
    this.desktop = createDesktopSession()
    this.stop = new AbortController()
    this.busy = false
    this.ownerWrite = false
    this.frame = null
  }

  interrupt() {
    this.stop.abort()
    this.stop = new AbortController()
    this.frame = null
    this.desktop.interrupt('control changed')
  }

  async owner(input, signal) {
    const action = operation.parse(input)
    if (action.type === 'probe') return this.run(cloudSchema.parse(input.target), action, signal)
    const { cloud, takeover, cloudSession, cloudControl } = this.agenda.read()
    if (cloudSession !== input.cloudSession) throw new Error('CHANGED')
    if (!cloud || action.type === 'run') throw new Error('NOT_CONFIGURED')
    const writing = !['observe', 'start'].includes(action.type)
    if (writing && (!takeover || cloudControl !== input.cloudControl)) throw new Error('TAKEOVER')
    if (writing && this.ownerWrite) throw new Error('BUSY')
    if (action.type === 'key' || action.type === 'type') {
      if (typeof input.ownerWindow !== 'string' || !/^[1-9]\d{0,15}$/.test(input.ownerWindow)) throw new Error('FOCUS')
      action.ownerWindow = input.ownerWindow
    }
    const observing = action.type === 'observe'
    if (!observing) this.frame = null
    const abort = observing ? signal : AbortSignal.any([this.stop.signal, ...(signal ? [signal] : [])])
    if (writing) this.ownerWrite = true
    try {
      const result = await this.run(cloud, observing ? action : { ...action, ownerFrame: true }, abort)
      const latest = this.agenda.read()
      if (latest.cloudSession !== cloudSession) throw new Error('CHANGED')
      if (writing && (!latest.takeover || latest.cloudControl !== cloudControl)) throw new Error('TAKEOVER')
      abort?.throwIfAborted()
      if (action.ownerWindow && result.dispatched === false) throw new Error('FOCUS')
      return result
    } finally {
      if (writing) this.ownerWrite = false
    }
  }

  async bot(agent, input, signal, attachments) {
    const { cloud, takeover } = this.agenda.read()
    if (input.type === 'status') {
      const { counts, latencyMs } = this.desktop.report()
      return {
        configured: Boolean(cloud), takeover, counts, latencyMs,
        ...(takeover && {
          ownerControl: true,
          next: 'STOP. The human owner controls this desktop. Only status is allowed. Do not check, observe or send any input. Ask the user to hand back control before continuing.',
        }),
      }
    }
    if (!cloud || takeover || this.busy || this.ownerWrite) throw new Error('Cloud computer unavailable or in owner control')
    const action = botAction(input)
    if (['start', 'probe'].includes(action.type)) throw new Error('Start the desktop from Settings')
    const abort = AbortSignal.any([this.stop.signal, ...(signal ? [signal] : [])])
    const ask = () => this.confirmations.ask({
      sessionId: agent.id, title: 'SSH · ' + cloud.user + '@' + cloud.host + ':' + cloud.port,
      body: JSON.stringify(action),
    }, abort)
    const validate = () => {
      abort.throwIfAborted()
      const state = this.agenda.read()
      if (state.takeover || JSON.stringify(state.cloud) !== JSON.stringify(cloud)) throw new Error('Cloud target changed')
    }
    this.busy = true
    try {
      if (action.type === 'check') {
        // Fixed SSH probe only. Never capture a window, start a desktop, or
        // accept a command or destination supplied by the model.
        const probe = await this.run(cloud, { type: 'probe' }, abort)
        validate()
        if (!probe.ok || !Array.isArray(probe.missing)) throw new Error('Invalid probe')
        return { online: true, desktopReady: probe.ready === true, missing: probe.missing }
      }
      if (action.type === 'run' || action.type === 'launch') {
        await ask()
        validate()
        this.frame = null
        const outcome = await this.run(cloud, action, abort)
        validate()
        return outcome
      }
      if (action.type === 'observe') {
        if (!attachments?.saveImage) throw new Error('Image attachments are unavailable')
        const { image, window, windowId } = await this.run(cloud, action, abort)
        validate()
        const attachment = await attachments.saveImage({ data: Buffer.from(image, 'base64'), mediaType: 'image/jpeg', name: 'desktop.jpg' })
        validate()
        if (this.desktop.report().paused) this.desktop.resume()
        const area = { imageWidth: 1280, imageHeight: 800, width: 1280, height: 800 }
        const { frame } = this.desktop.observe({ app: 'Cloud', window, area })
        this.frame = { id: frame.id, windowId, window }
        return {
          frame_id: frame.id, window, area, attachment,
          next: 'Pass this frame_id with exactly one click, double_click, right_click, type, key or scroll. Then observe again.',
        }
      }
      const frame = this.frame
      if (!frame || input.frame_id !== frame.id) throw new Error('STALE_FRAME')
      this.frame = null
      // One gesture per image. Every write is confirmed, including keystrokes.
      const pending = { ...action, sensitive: true }
      const { decisions: [decision], callId } = this.desktop.commit({ frameId: frame.id, actions: [pending] })
      if (decision.decision !== 'ASK_USER') return { decision: decision.decision }
      let dispatched = false
      try {
        await ask()
        validate()
        const next = this.desktop.release(callId, frame.id, { ...pending, id: decision.id })
        if (next.decision !== 'EXECUTE') return { decision: next.decision }
        const result = await this.run(cloud, { ...action, windowId: frame.windowId, window: frame.window }, abort)
        validate()
        dispatched = result.dispatched === true
        return { decision: dispatched ? 'DISPATCHED' : 'REPLAN', observeAgain: true }
      } finally {
        this.desktop.result({ callId, ok: dispatched, summary: dispatched ? 'Input sent. Verify by observing.' : 'No confirmed input' })
      }
    } finally { this.busy = false }
  }
}
