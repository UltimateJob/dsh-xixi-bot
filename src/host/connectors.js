/**
 * The Bot platform's own connectors: GitHub, GitLab, Feishu, WeCom, and email.
 *
 * Nothing here depends on another plugin. Each connector is a small API
 * client that takes its credentials from the plugin's private storage, can
 * prove the credentials with one call, and exposes a few bounded operations
 * as tools. Secrets never leave this module except in the request that needs
 * them; the list the panel reads carries no credential.
 */
import net from 'node:net'
import tls from 'node:tls'

const TIMEOUT_MS = 15000
const MAX_TEXT = 20000
const text = (value) => (typeof value === 'string' ? value.trim() : '')
const enc = encodeURIComponent

// Expose only messages generated here. A provider's response body, an IMAP
// greeting or an exception from fetch may include credentials or a signed URL.
class ConnectorError extends Error {}

const UNKNOWN_WRITE = 'The provider did not confirm the write. Check the destination before retrying.'

function expectResult(valid) {
  if (!valid) throw new ConnectorError('Unexpected connector response')
}

function identity(label, value, token) {
  const name = text(value)
  expectResult(name && name.length <= 256 && !/\s/.test(name) && name !== token && !(token.length >= 8 && name.includes(token)))
  return label + ': ' + name
}

function verifyIssue(id, url) {
  if (!(Number.isSafeInteger(id) && id > 0 && /^https?:\/\/\S+$/i.test(text(url)))) {
    throw new ConnectorError(UNKNOWN_WRITE)
  }
}

function base(value, fallback) {
  const raw = text(value) || fallback
  const url = URL.canParse(raw) ? new URL(raw) : null
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || /[?#\s\\]/.test(raw)) {
    throw new ConnectorError('Use a connector base URL without credentials, query or fragment')
  }
  return url.href.replace(/\/+$/, '')
}

function required(config, key, label) {
  const value = text(config?.[key])
  if (!value) throw new ConnectorError(label + ' is required')
  if (/[\r\n\0]/.test(value)) throw new ConnectorError('Invalid connector setting')
  return value
}

function bounded(value) {
  const string = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  return string.length > MAX_TEXT ? `${string.slice(0, MAX_TEXT)}…` : string
}

/** Access tokens live for the process, keyed by connector and credentials. */
const tokenCache = new Map()

function cachedToken(key) {
  const hit = tokenCache.get(key)
  if (hit && hit.expiresAt > Date.now() + 60000) return hit.token
  return null
}

function rememberToken(key, token, seconds) {
  tokenCache.set(key, { token, expiresAt: Date.now() + (Number(seconds) || 7200) * 1000 })
}

async function httpJson(url, options, fetchImpl) {
  const response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) {
    try { await response.body?.cancel() } catch { /* Do not surface transport details. */ }
    if (response.status === 401) throw new ConnectorError('Bad credentials')
    if (response.status === 403) throw new ConnectorError('Connector access denied')
    throw new ConnectorError(options.method === 'POST' ? UNKNOWN_WRITE : 'Connector request failed')
  }
  const raw = await response.text()
  const body = JSON.parse(raw)
  if (!body || typeof body !== 'object') throw new Error('Invalid API response')
  return body
}

// ---------------------------------------------------------------- GitHub ---

function github(config, fetchImpl) {
  const root = base(config.apiBase, 'https://api.github.com')
  const token = required(config, 'token', 'token')
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'dsh-xixi-bot',
  }
  const get = (path) => httpJson(`${root}${path}`, { headers }, fetchImpl)
  const post = (path, payload) => httpJson(`${root}${path}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }, fetchImpl)
  return {
    async test() {
      const user = await get('/user')
      return identity('GitHub', user.login, token)
    },
    async list_repositories() {
      const repos = await get('/user/repos?per_page=30&sort=updated')
      return repos.map((repo) => ({
        full_name: repo.full_name,
        private: repo.private === true,
        description: repo.description ?? null,
        open_issues: repo.open_issues_count ?? 0,
        updated_at: repo.updated_at ?? null,
      }))
    },
    async list_issues({ owner, repo, state = 'open' }) {
      const issues = await get(`/repos/${enc(owner)}/${enc(repo)}/issues?state=${enc(state)}&per_page=30`)
      return issues.map((issue) => ({
        number: issue.number,
        title: issue.title,
        state: issue.state,
        user: issue.user?.login ?? null,
        url: issue.html_url,
        created_at: issue.created_at,
      }))
    },
    async create_issue({ owner, repo, title, body = '' }) {
      const issue = await post(`/repos/${enc(owner)}/${enc(repo)}/issues`, { title, body })
      verifyIssue(issue.number, issue.html_url)
      return { number: issue.number, url: issue.html_url }
    },
    async search_issues({ query }) {
      const result = await get(`/search/issues?q=${enc(query)}&per_page=20`)
      return result.items.map((issue) => ({
        title: issue.title,
        state: issue.state,
        url: issue.html_url,
        repository: issue.repository_url?.split('/').slice(-2).join('/') ?? null,
      }))
    },
  }
}

// ---------------------------------------------------------------- GitLab ---

function gitlab(config, fetchImpl) {
  const instance = base(required(config, 'baseUrl', 'baseUrl'))
  const root = instance.endsWith('/api/v4') ? instance : instance + '/api/v4'
  const token = required(config, 'token', 'token')
  const headers = { accept: 'application/json', 'private-token': token, 'user-agent': 'dsh-xixi-bot' }
  const get = (path) => httpJson(`${root}${path}`, { headers }, fetchImpl)
  const post = (path, payload) => httpJson(`${root}${path}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }, fetchImpl)
  return {
    async test() {
      const user = await get('/user')
      return identity('GitLab', user.username, token)
    },
    async list_projects() {
      const projects = await get('/projects?membership=true&per_page=30&order_by=last_activity_at')
      return projects.map((project) => ({
        id: project.id,
        path: project.path_with_namespace,
        name: project.name,
        description: project.description ?? null,
        web_url: project.web_url,
        open_issues: project.open_issues_count ?? 0,
        last_activity_at: project.last_activity_at ?? null,
      }))
    },
    async list_issues({ project, state = 'opened' }) {
      const issues = await get(`/projects/${enc(project)}/issues?state=${enc(state)}&per_page=30`)
      return issues.map((issue) => ({
        iid: issue.iid,
        title: issue.title,
        state: issue.state,
        author: issue.author?.username ?? null,
        web_url: issue.web_url,
        created_at: issue.created_at,
      }))
    },
    async create_issue({ project, title, description = '' }) {
      const issue = await post(`/projects/${enc(project)}/issues`, { title, description })
      verifyIssue(issue.iid, issue.web_url)
      return { iid: issue.iid, web_url: issue.web_url }
    },
    async list_merge_requests({ project, state = 'opened' }) {
      const requests = await get(`/projects/${enc(project)}/merge_requests?state=${enc(state)}&per_page=30`)
      return requests.map((request) => ({
        iid: request.iid,
        title: request.title,
        state: request.state,
        author: request.author?.username ?? null,
        source_branch: request.source_branch,
        target_branch: request.target_branch,
        web_url: request.web_url,
      }))
    },
  }
}

// ---------------------------------------------------------------- Feishu ---

function feishu(config, fetchImpl) {
  const root = base(config.apiBase, 'https://open.feishu.cn/open-apis')
  const appId = required(config, 'appId', 'appId')
  const appSecret = required(config, 'appSecret', 'appSecret')
  const key = `feishu:${root}:${appId}:${appSecret}`
  async function token() {
    const known = cachedToken(key)
    if (known) return known
    const body = await httpJson(`${root}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    }, fetchImpl)
    if (body.code !== 0 || !text(body.tenant_access_token)) {
      throw new ConnectorError('Feishu rejected the app credentials')
    }
    rememberToken(key, body.tenant_access_token, body.expire)
    return body.tenant_access_token
  }
  async function call(path, options = {}) {
    const access = await token()
    const body = await httpJson(`${root}${path}`, {
      ...options,
      headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    }, fetchImpl)
    if (body.code !== 0 || !body.data) throw new Error('Invalid Feishu response')
    return body.data
  }
  return {
    async test() {
      await token()
      return 'Feishu: app credentials accepted'
    },
    async list_chats() {
      const data = await call('/im/v1/chats?page_size=50')
      return data.items.map((chat) => ({ chat_id: chat.chat_id, name: chat.name, description: chat.description ?? null }))
    },
    async send_message({ receive_id, text: message }) {
      const data = await call('/im/v1/messages?receive_id_type=chat_id', {
        method: 'POST',
        body: JSON.stringify({ receive_id, msg_type: 'text', content: JSON.stringify({ text: message }) }),
      })
      if (!text(data.message_id)) throw new ConnectorError(UNKNOWN_WRITE)
      return { message_id: data.message_id }
    },
    async read_document({ document_id }) {
      const data = await call(`/docx/v1/documents/${enc(document_id)}/raw_content`)
      expectResult(typeof data.content === 'string')
      return { content: bounded(data.content) }
    },
  }
}

// ----------------------------------------------------------------- WeCom ---

function wecom(config, fetchImpl) {
  const root = base(config.apiBase, 'https://qyapi.weixin.qq.com/cgi-bin')
  const corpId = required(config, 'corpId', 'corpId')
  const corpSecret = required(config, 'corpSecret', 'corpSecret')
  const agentId = Number(required(config, 'agentId', 'agentId'))
  if (!Number.isSafeInteger(agentId) || agentId <= 0) throw new ConnectorError('Invalid WeCom agent ID')
  const key = `wecom:${root}:${corpId}:${corpSecret}`
  async function token() {
    const known = cachedToken(key)
    if (known) return known
    const body = await httpJson(`${root}/gettoken?corpid=${enc(corpId)}&corpsecret=${enc(corpSecret)}`, {}, fetchImpl)
    if (body.errcode !== 0 || !text(body.access_token)) {
      throw new ConnectorError('WeCom rejected the credentials')
    }
    rememberToken(key, body.access_token, body.expires_in)
    return body.access_token
  }
  async function call(path, options = {}) {
    const access = await token()
    const separator = path.includes('?') ? '&' : '?'
    const body = await httpJson(`${root}${path}${separator}access_token=${enc(access)}`, {
      ...options,
      headers: { 'content-type': 'application/json' },
    }, fetchImpl)
    if (body.errcode !== 0) throw new Error('Invalid WeCom response')
    return body
  }
  return {
    async test() {
      await token()
      return 'WeCom: credentials accepted'
    },
    async send_message({ touser, text: message }) {
      const body = await call('/message/send', {
        method: 'POST',
        body: JSON.stringify({ touser, msgtype: 'text', agentid: agentId, text: { content: message } }),
      })
      if (!text(body.msgid)) throw new ConnectorError(UNKNOWN_WRITE)
      return { msgid: body.msgid, invaliduser: body.invaliduser || '' }
    },
    async list_users({ department_id = 1 }) {
      const body = await call(`/user/list?department_id=${enc(String(department_id))}&fetch_child=1`)
      return body.userlist.map((user) => ({ userid: user.userid, name: user.name, email: user.email || '', mobile: user.mobile || '' }))
    },
  }
}

// ----------------------------------------------------------------- Email ---

/** A line reader over a socket, with the literal reads IMAP needs. */
class Wire {
  constructor(socket) {
    this.socket = socket
    this.buffer = ''
    this.pending = []
    this.waiters = []
    this.ended = false
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      this.buffer += chunk
      this.drain()
    })
    socket.on('end', () => this.finish())
    socket.on('close', () => this.finish())
    socket.on('error', (error) => this.finish(error))
  }

  finish(error) {
    if (this.ended) return
    this.ended = true
    for (const waiter of this.waiters.splice(0)) waiter.reject(error || new Error('connection closed'))
    for (const pending of this.pending.splice(0)) pending.reject(error || new Error('connection closed'))
  }

  drain() {
    while (this.pending.length > 0 && this.pending[0].test(this.buffer)) {
      const next = this.pending.shift()
      const result = next.take(this.buffer)
      this.buffer = result.rest
      next.resolve(result.value)
    }
    if (this.pending.length === 0 && this.buffer.length > 0) {
      const waiter = this.waiters.shift()
      if (waiter) waiter.resolve()
    }
  }

  /** Wait until `test` matches the buffer, then take its value. */
  read(test, take) {
    return new Promise((resolve, reject) => {
      if (this.ended) {
        reject(new Error('connection closed'))
        return
      }
      this.pending.push({ test, take, resolve, reject })
      this.drain()
    })
  }

  write(line) {
    this.socket.write(`${line}\r\n`)
  }

  end() {
    try {
      this.socket.end()
    } catch {
      // Already closed.
    }
  }
}

const LINE = /([^\n]*)\n/
const FINAL = /^\d{3}(?: |$)/
const LITERAL = /\{(\d+)\}\r?$/

function connect(options) {
  return new Promise((resolve, reject) => {
    const socket = options.secure
      ? tls.connect({ host: options.host, port: options.port, servername: options.host, rejectUnauthorized: !options.insecure })
      : net.connect({ host: options.host, port: options.port })
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('connection timed out')))
    socket.once('error', reject)
    socket.once(options.secure ? 'secureConnect' : 'connect', () => {
      socket.removeListener('error', reject)
      resolve(socket)
    })
  })
}

/**
 * Read one protocol reply. `expect` is an SMTP code, an IMAP tag, or
 * undefined to accept any completion.
 */
async function reply(wire, expect) {
  const tagged = typeof expect === 'string' ? new RegExp(`^${expect} (OK|NO|BAD)\\b`, 'i') : null
  let line = await nextLine(wire)
  const lines = []
  while (!(tagged ? tagged.test(line) : FINAL.test(line))) {
    lines.push(line)
    line = await nextLine(wire)
  }
  if (tagged) {
    if (tagged.exec(line)[1].toUpperCase() !== 'OK') throw new ConnectorError('IMAP request rejected')
    return { status: 200, lines }
  }
  const status = Number(line.slice(0, 3))
  if (expect !== undefined && status !== expect) throw new ConnectorError('SMTP ' + status + ' rejected')
  return { status, lines }
}

async function literal(wire, size) {
  return wire.read((buffer) => Buffer.byteLength(buffer, 'utf8') >= size, (buffer) => {
    const raw = Buffer.from(buffer, 'utf8')
    return { value: raw.subarray(0, size).toString('utf8'), rest: raw.subarray(size).toString('utf8') }
  })
}

const quote = (value) => `"${String(value).replace(/["\\]/g, '\\$&')}"`

async function imapSession(config, run) {
  const host = required(config, 'imapHost', 'imapHost')
  const port = Number(text(config.imapPort)) || 993
  const insecure = config.insecure === true
  const wire = new Wire(await connect({ host, port, secure: !insecure, insecure }))
  try {
    const greeting = await nextLine(wire)
    if (!/^\* OK\b/i.test(greeting)) throw new ConnectorError('Invalid IMAP greeting')
    let tag = 0
    const command = async (name) => {
      tag += 1
      wire.write(`A${tag} ${name}`)
      return reply(wire, `A${tag}`)
    }
    await command(`LOGIN ${quote(required(config, 'imapUser', 'imapUser'))} ${quote(required(config, 'imapPassword', 'imapPassword'))}`)
    try {
      return await run({ wire, command, fetchTag: 0 })
    } finally {
      try {
        await command('LOGOUT')
      } catch {
        // The server may close first; the session is over either way.
      }
    }
  } finally {
    wire.end()
  }
}

function headerOf(raw, name) {
  const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ')
  const match = new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(unfolded)
  return match ? match[1].trim() : ''
}

/** One `UID FETCH` of a section; the literal and the tagged completion are both consumed. */
async function imapFetch(session, uid, section) {
  if (!/^[1-9]\d{0,9}$/.test(uid)) throw new ConnectorError('Expected a message UID')
  const { wire } = session
  const tag = `F${++session.fetchTag}`
  const complete = new RegExp(`^${tag} (OK|NO|BAD)\\b`, 'i')
  wire.write(`${tag} UID FETCH ${uid} (BODY.PEEK[${section}])`)
  // Untagged mailbox updates can precede FETCH. A vanished UID can also
  // produce an immediate tagged OK without a literal, even for a valid UID.
  let raw = null
  for (;;) {
    const line = await nextLine(wire)
    const status = complete.exec(line)
    if (status) {
      if (status[1].toUpperCase() !== 'OK') throw new ConnectorError('IMAP message fetch failed')
      return raw
    }
    const size = LITERAL.exec(line)
    if (!size) continue
    const body = await literal(wire, Number(size[1]))
    const returnedUid = /\bUID (\d+)\b/i.exec(line)?.[1]
    if (/^\* \d+ FETCH\b/i.test(line) && (!returnedUid || returnedUid === String(uid))) raw = body
  }
}

async function imapHeaders(session, uid) {
  const raw = await imapFetch(session, uid, 'HEADER.FIELDS (SUBJECT FROM DATE)')
  if (raw === null) return null
  return { uid, subject: headerOf(raw, 'subject'), from: headerOf(raw, 'from'), date: headerOf(raw, 'date') }
}

async function nextLine(wire) {
  return wire.read((buffer) => LINE.test(buffer), (buffer) => {
    const match = LINE.exec(buffer)
    return { value: match[1].replace(/\r$/, ''), rest: buffer.slice(match[0].length) }
  })
}

function checkAddress(address) {
  // One envelope address per approved recipient. Do not accept display names,
  // address lists, control characters or extra SMTP commands.
  if (typeof address !== 'string' || address.length > 254 || /[\s\x00-\x1f\x7f<>,;:"\\]/u.test(address)
      || !/^[^@]+@[^@]+$/.test(address)) {
    throw new ConnectorError('Expected one email address')
  }
}

function email(config) {
  const from = text(config.from) || text(config.smtpUser)
  return {
    async test() {
      await imapSession(config, async () => undefined)
      await smtpSession(config, async ({ command }) => {
        await command('QUIT', 221)
      })
      return 'Email: IMAP and SMTP accepted'
    },
    async list_messages({ limit = 20 }) {
      const count = Math.min(50, Math.max(1, Number(limit) || 20))
      return imapSession(config, async (session) => {
        await session.command('SELECT INBOX')
        const search = await session.command('UID SEARCH ALL')
        const uids = (search.lines.find((line) => line.startsWith('* SEARCH')) || '').split(' ').slice(2).filter(Boolean)
        const newest = uids.slice(-count).reverse()
        const messages = []
        for (const uid of newest) {
          const headers = await imapHeaders(session, uid)
          if (headers) messages.push(headers)
        }
        return messages
      })
    },
    async read_message({ uid }) {
      return imapSession(config, async (session) => {
        await session.command('SELECT INBOX')
        const header = await imapHeaders(session, uid)
        if (!header) throw new ConnectorError('Message no longer available')
        const body = await imapFetch(session, uid, 'TEXT')
        if (body === null) throw new ConnectorError('Message no longer available')
        return { ...header, text: bounded(body) }
      })
    },
    async send_mail({ to, subject, text: message }) {
      checkAddress(to)
      checkAddress(from)
      await smtpSession(config, async ({ command, wire }) => {
        await command(`MAIL FROM:<${from}>`, 250)
        await command(`RCPT TO:<${to}>`, 250)
        await command('DATA', 354)
        const headers = [
          `From: ${from}`,
          `To: ${to}`,
          `Subject: ${String(subject).replace(/[\r\n]+/g, ' ')}`,
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=utf-8',
          'Content-Transfer-Encoding: base64',
          `Date: ${new Date().toUTCString()}`,
        ]
        const body = Buffer.from(String(message).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n')
        wire.socket.write(`${headers.join('\r\n')}\r\n\r\n${body}\r\n.\r\n`)
        await reply(wire, 250)
        // DATA was accepted. A dropped connection during QUIT must not
        // report a failed send or encourage a duplicate delivery.
        try { wire.write('QUIT') } catch { /* session cleanup only */ }
      })
      return { accepted: true, to }
    },
  }
}

async function smtpSession(config, run) {
  const host = required(config, 'smtpHost', 'smtpHost')
  const smtpPort = Number(text(config.smtpPort)) || 465
  const insecure = config.insecure === true
  // 465 is implicit TLS; every other port starts plain and upgrades with STARTTLS.
  const socket = await connect({ host, port: smtpPort, secure: smtpPort === 465, insecure })
  let wire = new Wire(socket)
  try {
    await reply(wire, 220)
    const command = async (line, code) => {
      wire.write(line)
      return reply(wire, code)
    }
    await command('EHLO dsh-xixi-bot', 250)
    if (smtpPort !== 465 && !insecure) {
      await command('STARTTLS', 220)
      const secure = await new Promise((resolve, reject) => {
        const upgraded = tls.connect({ socket, servername: host, rejectUnauthorized: true })
        upgraded.once('error', reject)
        upgraded.once('secureConnect', () => resolve(upgraded))
      })
      wire = new Wire(secure)
      await command('EHLO dsh-xixi-bot', 250)
    }
    const user = required(config, 'smtpUser', 'smtpUser')
    const password = required(config, 'smtpPassword', 'smtpPassword')
    await command('AUTH LOGIN', 334)
    wire.write(Buffer.from(user, 'utf8').toString('base64'))
    await reply(wire, 334)
    wire.write(Buffer.from(password, 'utf8').toString('base64'))
    await reply(wire, 235)
    return await run({ wire, command })
  } finally {
    wire.end()
  }
}

// ----------------------------------------------------------- definitions ---

const string = (description) => ({ type: 'string', description })

export const CONNECTORS = Object.freeze([
  Object.freeze({
    id: 'github',
    name: Object.freeze({ zh: 'GitHub', en: 'GitHub' }),
    description: Object.freeze({ zh: '仓库、Issue 与搜索', en: 'Repositories, issues, and search' }),
    guide: Object.freeze({
      zh: '1. 打开 GitHub → Settings → Developer settings → Personal access tokens。2. 建一个 fine-grained 或 classic 令牌，仓库范围只选要用的；至少给 Issues 读写和 Metadata 只读。3. 复制令牌（只显示一次）填到「个人访问令牌」。GitHub Enterprise 把 API 地址改成 https://你的域名/api/v3。',
      en: '1. Open GitHub → Settings → Developer settings → Personal access tokens. 2. Create a fine-grained or classic token scoped to the repositories you need; give it Issues read/write and Metadata read at least. 3. Copy the token (shown once) into "Personal access token". For GitHub Enterprise set the API base URL to https://your-host/api/v3.',
    }),
    fields: Object.freeze([
      Object.freeze({ key: 'token', label: Object.freeze({ zh: '个人访问令牌', en: 'Personal access token' }), secret: true, required: true, placeholder: 'ghp_…' }),
      Object.freeze({ key: 'apiBase', label: Object.freeze({ zh: 'API 地址（GitHub Enterprise 可改）', en: 'API base URL (for GitHub Enterprise)' }), secret: false, required: false, placeholder: 'https://api.github.com' }),
    ]),
    create: github,
    tools: Object.freeze([
      Object.freeze({ name: 'list_repositories', description: 'List the repositories the token can see, most recently updated first.', parameters: { type: 'object', properties: {}, additionalProperties: false } }),
      Object.freeze({ name: 'list_issues', description: 'List issues of one repository.', parameters: { type: 'object', properties: { owner: string('Repository owner.'), repo: string('Repository name.'), state: string('open, closed, or all. Defaults to open.') }, required: ['owner', 'repo'], additionalProperties: false } }),
      Object.freeze({ name: 'create_issue', description: 'Create one issue in a repository.', parameters: { type: 'object', properties: { owner: string('Repository owner.'), repo: string('Repository name.'), title: string('Issue title.'), body: string('Issue body.') }, required: ['owner', 'repo', 'title'], additionalProperties: false } }),
      Object.freeze({ name: 'search_issues', description: 'Search issues and pull requests with GitHub search syntax.', parameters: { type: 'object', properties: { query: string('GitHub search query.') }, required: ['query'], additionalProperties: false } }),
    ]),
  }),
  Object.freeze({
    id: 'gitlab',
    name: Object.freeze({ zh: 'GitLab', en: 'GitLab' }),
    description: Object.freeze({ zh: '自建或托管实例的项目、Issue、合并请求', en: 'Projects, issues, and merge requests on your instance' }),
    guide: Object.freeze({
      zh: '1. 「实例地址」填 GitLab 首页地址，例如 https://gitlab.example.com（不要带 /api/v4）。2. 打开 GitLab → 右上角头像 → Edit profile → Access tokens。3. 勾选 read_api（只读）；要建 Issue 就勾 api。设过期时间后创建，复制令牌（只显示一次）填到「访问令牌」。',
      en: '1. Put the GitLab home URL in "Instance URL", such as https://gitlab.example.com (without /api/v4). 2. Open GitLab → your avatar → Edit profile → Access tokens. 3. Check read_api for reading, or api if issues should be created. Set an expiry, create the token, and copy it (shown once) into "Access token".',
    }),
    fields: Object.freeze([
      Object.freeze({ key: 'baseUrl', label: Object.freeze({ zh: '实例地址', en: 'Instance URL' }), secret: false, required: true, placeholder: 'https://gitlab.example.com' }),
      Object.freeze({ key: 'token', label: Object.freeze({ zh: '访问令牌', en: 'Access token' }), secret: true, required: true, placeholder: 'glpat-…' }),
    ]),
    create: gitlab,
    tools: Object.freeze([
      Object.freeze({ name: 'list_projects', description: 'List the projects the token is a member of, most recently active first.', parameters: { type: 'object', properties: {}, additionalProperties: false } }),
      Object.freeze({ name: 'list_issues', description: 'List issues of one project.', parameters: { type: 'object', properties: { project: string('Project id, or the full path such as group/project.'), state: string('opened, closed, or all. Defaults to opened.') }, required: ['project'], additionalProperties: false } }),
      Object.freeze({ name: 'create_issue', description: 'Create one issue in a project.', parameters: { type: 'object', properties: { project: string('Project id, or the full path such as group/project.'), title: string('Issue title.'), description: string('Issue description.') }, required: ['project', 'title'], additionalProperties: false } }),
      Object.freeze({ name: 'list_merge_requests', description: 'List merge requests of one project.', parameters: { type: 'object', properties: { project: string('Project id, or the full path such as group/project.'), state: string('opened, closed, merged, or all. Defaults to opened.') }, required: ['project'], additionalProperties: false } }),
    ]),
  }),
  Object.freeze({
    id: 'feishu',
    name: Object.freeze({ zh: '飞书', en: 'Feishu' }),
    description: Object.freeze({ zh: '群聊列表、发消息、读云文档', en: 'Chats, messages, and documents' }),
    guide: Object.freeze({
      zh: '1. 打开飞书开放平台 open.feishu.cn，创建「企业自建应用」。2. 在「凭证与基础信息」里复制 App ID 和 App Secret。3. 在「权限管理」里开通群组、消息、文档对应权限并发布版本；把应用拉进要用的群。',
      en: '1. Open the Feishu open platform at open.feishu.cn and create a custom app. 2. Copy the App ID and App Secret from Credentials & Basic Info. 3. Grant the group, message, and document permissions, publish a version, and add the app to the chats you want it in.',
    }),
    fields: Object.freeze([
      Object.freeze({ key: 'appId', label: Object.freeze({ zh: '应用 App ID', en: 'App ID' }), secret: false, required: true, placeholder: 'cli_…' }),
      Object.freeze({ key: 'appSecret', label: Object.freeze({ zh: '应用 App Secret', en: 'App Secret' }), secret: true, required: true, placeholder: '' }),
    ]),
    create: feishu,
    tools: Object.freeze([
      Object.freeze({ name: 'list_chats', description: 'List the chats the app is in.', parameters: { type: 'object', properties: {}, additionalProperties: false } }),
      Object.freeze({ name: 'send_message', description: 'Send one text message to a Feishu chat.', parameters: { type: 'object', properties: { receive_id: string('The chat id from list_chats.'), text: string('The message text.') }, required: ['receive_id', 'text'], additionalProperties: false } }),
      Object.freeze({ name: 'read_document', description: 'Read the plain text of one Feishu document.', parameters: { type: 'object', properties: { document_id: string('The document id from its URL.') }, required: ['document_id'], additionalProperties: false } }),
    ]),
  }),
  Object.freeze({
    id: 'wecom',
    name: Object.freeze({ zh: '企业微信', en: 'WeCom' }),
    description: Object.freeze({ zh: '应用消息、通讯录', en: 'App messages and contacts' }),
    guide: Object.freeze({
      zh: '1. 打开企业微信管理后台 → 应用管理 → 自建 → 创建应用，记下 AgentId 和 Secret。2. 在「我的企业」里复制企业 ID。3. 在应用的「企业可信IP」里加上运行 DSH 的机器出口 IP，否则接口会拒绝。',
      en: '1. Open the WeCom admin console → App Management → Custom → create an app and note its Agent ID and Secret. 2. Copy the Corp ID from My Enterprise. 3. Add the outbound IP of the machine running DSH to the trusted IPs of the app, or the API refuses the calls.',
    }),
    fields: Object.freeze([
      Object.freeze({ key: 'corpId', label: Object.freeze({ zh: '企业 ID', en: 'Corp ID' }), secret: false, required: true, placeholder: 'ww…' }),
      Object.freeze({ key: 'corpSecret', label: Object.freeze({ zh: '应用 Secret', en: 'App Secret' }), secret: true, required: true, placeholder: '' }),
      Object.freeze({ key: 'agentId', label: Object.freeze({ zh: '应用 AgentId', en: 'Agent ID' }), secret: false, required: true, placeholder: '1000002' }),
    ]),
    create: wecom,
    tools: Object.freeze([
      Object.freeze({ name: 'send_message', description: 'Send one text message from the app to members.', parameters: { type: 'object', properties: { touser: string('Member user ids separated by "|", or "@all".'), text: string('The message text.') }, required: ['touser', 'text'], additionalProperties: false } }),
      Object.freeze({ name: 'list_users', description: 'List members of a department with their contact details.', parameters: { type: 'object', properties: { department_id: string('Department id. Defaults to 1.') }, additionalProperties: false } }),
    ]),
  }),
  Object.freeze({
    id: 'email',
    name: Object.freeze({ zh: '邮箱', en: 'Email' }),
    description: Object.freeze({ zh: 'IMAP 收信与 SMTP 发信', en: 'IMAP inbox and SMTP sending' }),
    guide: Object.freeze({
      zh: '1. 多数邮箱要用「授权码」而不是登录密码：QQ 邮箱、163、Gmail、Outlook 都在邮箱设置里生成。2. IMAP 常用 993；SMTP 常用 465（加密）或 587（先明文再升级）。3. 自建服务器没有公网证书时，勾选「允许明文或不校验证书」。',
      en: '1. Most providers want an app password, not the login password; QQ Mail, 163, Gmail, and Outlook generate one in the mailbox settings. 2. IMAP is usually 993; SMTP is usually 465 (encrypted) or 587 (plain, then upgraded). 3. For a self-hosted server without a public certificate, tick "Allow plaintext or unverified certificates".',
    }),
    fields: Object.freeze([
      Object.freeze({ key: 'imapHost', label: Object.freeze({ zh: 'IMAP 服务器', en: 'IMAP host' }), secret: false, required: true, placeholder: 'imap.example.com' }),
      Object.freeze({ key: 'imapPort', label: Object.freeze({ zh: 'IMAP 端口', en: 'IMAP port' }), secret: false, required: false, placeholder: '993' }),
      Object.freeze({ key: 'imapUser', label: Object.freeze({ zh: 'IMAP 账号', en: 'IMAP user' }), secret: false, required: true, placeholder: 'me@example.com' }),
      Object.freeze({ key: 'imapPassword', label: Object.freeze({ zh: 'IMAP 密码 / 授权码', en: 'IMAP password or app token' }), secret: true, required: true, placeholder: '' }),
      Object.freeze({ key: 'smtpHost', label: Object.freeze({ zh: 'SMTP 服务器', en: 'SMTP host' }), secret: false, required: true, placeholder: 'smtp.example.com' }),
      Object.freeze({ key: 'smtpPort', label: Object.freeze({ zh: 'SMTP 端口', en: 'SMTP port' }), secret: false, required: false, placeholder: '465' }),
      Object.freeze({ key: 'smtpUser', label: Object.freeze({ zh: 'SMTP 账号', en: 'SMTP user' }), secret: false, required: true, placeholder: 'me@example.com' }),
      Object.freeze({ key: 'smtpPassword', label: Object.freeze({ zh: 'SMTP 密码 / 授权码', en: 'SMTP password or app token' }), secret: true, required: true, placeholder: '' }),
      Object.freeze({ key: 'from', label: Object.freeze({ zh: '发件人（可留空）', en: 'From address (optional)' }), secret: false, required: false, placeholder: 'me@example.com' }),
      Object.freeze({ key: 'insecure', label: Object.freeze({ zh: '允许明文或不校验证书（仅自建服务器）', en: 'Allow plaintext or unverified certificates (self-hosted only)' }), secret: false, required: false, boolean: true }),
    ]),
    create: email,
    tools: Object.freeze([
      Object.freeze({ name: 'list_messages', description: 'List the newest messages in the inbox with their subjects and senders.', parameters: { type: 'object', properties: { limit: { type: 'number', description: 'How many messages, 1 to 50. Defaults to 20.' } }, additionalProperties: false } }),
      Object.freeze({ name: 'read_message', description: 'Read one message by the uid list_messages returned.', parameters: { type: 'object', properties: { uid: string('The message uid.') }, required: ['uid'], additionalProperties: false } }),
      Object.freeze({ name: 'send_mail', description: 'Send one plain-text mail.', parameters: { type: 'object', properties: { to: string('Recipient address.'), subject: string('Subject.'), text: string('Body text.') }, required: ['to', 'subject', 'text'], additionalProperties: false } }),
    ]),
  }),
])

export const CONNECTOR_IDS = Object.freeze(CONNECTORS.map((connector) => connector.id))

export function connectorById(id) {
  return CONNECTORS.find((connector) => connector.id === id) ?? null
}

/** Keep the known keys only, and require the fields the connector marks required. */
export function normalizeConnectorConfig(definition, input, previous = null) {
  const config = {}
  for (const field of definition.fields) {
    const raw = input && typeof input === 'object' ? input[field.key] : undefined
    if (field.boolean) {
      config[field.key] = raw === true
      continue
    }
    const value = text(raw)
    if (value) {
      config[field.key] = value
    } else if (field.secret && previous && typeof previous[field.key] === 'string') {
      // A blank secret keeps what is stored, so testing never needs a retype.
      config[field.key] = previous[field.key]
    } else if (field.required) {
      throw new Error(`${field.key} is required`)
    }
  }
  return config
}

/** Run one operation of a connector with its stored credentials. */
export async function runConnector(definition, config, toolName, args, options = {}) {
  if (toolName !== 'test' && !definition.tools.some(tool => tool.name === toolName)) {
    throw new ConnectorError('unknown operation')
  }
  try {
    const client = definition.create(config, options.fetchImpl ?? fetch)
    return await client[toolName](args && typeof args === 'object' ? args : {})
  } catch (error) {
    if (error instanceof ConnectorError) throw error
    if (['create_issue', 'send_message', 'send_mail'].includes(toolName)) throw new ConnectorError(UNKNOWN_WRITE)
    throw new ConnectorError('Connector request failed. Check your settings and try again.')
  }
}
