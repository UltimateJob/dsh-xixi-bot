import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const {
  CONNECTORS,
  CONNECTOR_IDS,
  connectorById,
  normalizeConnectorConfig,
  runConnector,
} = require(path.join(ROOT, 'src/host/connectors.js'))

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()))
}

/** A mock HTTP API that answers the routes each connector calls. */
async function mockApi(routes) {
  const seen = []
  const server = http.createServer((request, response) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      seen.push({ method: request.method, url: request.url, authorization: request.headers.authorization ?? null, privateToken: request.headers['private-token'] ?? null, body })
      const route = routes[`${request.method} ${request.url.split('?')[0]}`] ?? routes[`${request.method} ${request.url}`]
      if (!route) {
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ message: 'not found' }))
        return
      }
      const status = route.status ?? 200
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(typeof route.body === 'function' ? route.body(request.url, body) : route.body))
    })
  })
  const port = await listen(server)
  return { base: `http://127.0.0.1:${port}`, seen, close: () => close(server) }
}

test('the platform ships five connectors with their own fields, guides, and tools', () => {
  assert.deepEqual(CONNECTOR_IDS, ['github', 'gitlab', 'feishu', 'wecom', 'email'])
  for (const connector of CONNECTORS) {
    assert.ok(connector.guide.zh.length > 40 && connector.guide.en.length > 40, `${connector.id} needs a guide`)
  }
  for (const connector of CONNECTORS) {
    assert.ok(connector.fields.some((field) => field.required), `${connector.id} needs a required field`)
    assert.ok(connector.tools.length > 0, `${connector.id} needs tools`)
    for (const tool of connector.tools) assert.match(tool.name, /^[a-z_]+$/)
  }
  assert.equal(connectorById('nope'), null)
})

test('a blank secret keeps the stored one and unknown keys are dropped', () => {
  const github = connectorById('github')
  const config = normalizeConnectorConfig(github, { token: '  ghp_new ', apiBase: 'https://ghe.example/api/v3', extra: 'x' })
  assert.deepEqual(config, { token: 'ghp_new', apiBase: 'https://ghe.example/api/v3' })
  const kept = normalizeConnectorConfig(github, { token: '' }, { token: 'ghp_old' })
  assert.deepEqual(kept, { token: 'ghp_old' })
  assert.throws(() => normalizeConnectorConfig(github, { token: '' }), /token is required/)
  const email = normalizeConnectorConfig(connectorById('email'), {
    imapHost: 'imap.example.com', imapUser: 'me', imapPassword: 'p', smtpHost: 'smtp.example.com', smtpUser: 'me', smtpPassword: 'p', insecure: true,
  })
  assert.equal(email.insecure, true)
  assert.equal(email.imapPort, undefined)
})

test('GitHub reads repositories, lists and creates issues, and searches', async () => {
  const api = await mockApi({
    'GET /user': { body: { login: 'xixi' } },
    'GET /user/repos': { body: [{ full_name: 'xixi/bot', private: false, description: null, open_issues_count: 2, updated_at: '2026-01-01T00:00:00Z' }] },
    'GET /repos/xixi/bot/issues': { body: [{ number: 7, title: 'Fix', state: 'open', user: { login: 'xixi' }, html_url: 'https://github.com/xixi/bot/issues/7', created_at: '2026-01-02T00:00:00Z' }] },
    'POST /repos/xixi/bot/issues': { status: 201, body: { number: 8, html_url: 'https://github.com/xixi/bot/issues/8' } },
    'GET /search/issues': { body: { items: [{ title: 'Fix', state: 'open', html_url: 'https://github.com/xixi/bot/issues/7', repository_url: 'https://api.github.com/repos/xixi/bot' }] } },
  })
  try {
    const definition = connectorById('github')
    const config = { token: 'ghp_test', apiBase: api.base }
    assert.equal(await runConnector(definition, config, 'test', {}), 'GitHub: xixi')
    assert.deepEqual(await runConnector(definition, config, 'list_repositories', {}), [
      { full_name: 'xixi/bot', private: false, description: null, open_issues: 2, updated_at: '2026-01-01T00:00:00Z' },
    ])
    assert.equal((await runConnector(definition, config, 'list_issues', { owner: 'xixi', repo: 'bot' }))[0].number, 7)
    assert.deepEqual(await runConnector(definition, config, 'create_issue', { owner: 'xixi', repo: 'bot', title: 'New', body: 'B' }), {
      number: 8, url: 'https://github.com/xixi/bot/issues/8',
    })
    assert.equal((await runConnector(definition, config, 'search_issues', { query: 'fix' }))[0].repository, 'xixi/bot')
    assert.equal(api.seen[0].authorization, 'Bearer ghp_test')
    assert.deepEqual(JSON.parse(api.seen.find((call) => call.method === 'POST').body), { title: 'New', body: 'B' })
    await assert.rejects(() => runConnector(definition, config, 'nope', {}), /unknown operation/)
  } finally {
    await api.close()
  }
})

test('GitLab reads projects, issues, and merge requests from an instance', async () => {
  const api = await mockApi({
    'GET /api/v4/user': { body: { username: 'xixi' } },
    'GET /api/v4/projects': { body: [{ id: 7, path_with_namespace: 'team/bot', name: 'bot', description: null, web_url: 'https://gitlab.example.com/team/bot', open_issues_count: 2, last_activity_at: '2026-01-01T00:00:00Z' }] },
    'GET /api/v4/projects/team%2Fbot/issues': { body: [{ iid: 3, title: 'Fix', state: 'opened', author: { username: 'xixi' }, web_url: 'https://gitlab.example.com/team/bot/-/issues/3', created_at: '2026-01-02T00:00:00Z' }] },
    'POST /api/v4/projects/team%2Fbot/issues': { status: 201, body: { iid: 4, web_url: 'https://gitlab.example.com/team/bot/-/issues/4' } },
    'GET /api/v4/projects/7/merge_requests': { body: [{ iid: 1, title: 'MR', state: 'opened', author: { username: 'xixi' }, source_branch: 'feat', target_branch: 'main', web_url: 'https://gitlab.example.com/team/bot/-/merge_requests/1' }] },
  })
  try {
    const definition = connectorById('gitlab')
    const config = { baseUrl: `${api.base}/`, token: 'glpat_good' }
    assert.equal(await runConnector(definition, config, 'test', {}), 'GitLab: xixi')
    assert.deepEqual(await runConnector(definition, config, 'list_projects', {}), [
      { id: 7, path: 'team/bot', name: 'bot', description: null, web_url: 'https://gitlab.example.com/team/bot', open_issues: 2, last_activity_at: '2026-01-01T00:00:00Z' },
    ])
    const issues = await runConnector(definition, config, 'list_issues', { project: 'team/bot' })
    assert.equal(issues[0].iid, 3)
    assert.equal(issues[0].author, 'xixi')
    // A project path is encoded into one path segment.
    assert.ok(api.seen.at(-1).url.startsWith('/api/v4/projects/team%2Fbot/issues'))
    assert.deepEqual(await runConnector(definition, config, 'create_issue', { project: 'team/bot', title: 'New', description: 'B' }), {
      iid: 4, web_url: 'https://gitlab.example.com/team/bot/-/issues/4',
    })
    assert.deepEqual(JSON.parse(api.seen.at(-1).body), { title: 'New', description: 'B' })
    const requests = await runConnector(definition, config, 'list_merge_requests', { project: 7 })
    assert.equal(requests[0].source_branch, 'feat')
    // The token travels in GitLab's own header, and the base URL gets /api/v4.
    assert.equal(api.seen[0].url, '/api/v4/user')
    assert.equal(api.seen[0].privateToken, 'glpat_good')
    await assert.rejects(() => runConnector(definition, { baseUrl: api.base }, 'test', {}), /token is required/)
  } finally {
    await api.close()
  }
})

test('Feishu exchanges app credentials for a token and calls the open APIs with it', async () => {
  const api = await mockApi({
    'POST /auth/v3/tenant_access_token/internal': { body: (url, body) => {
      const input = JSON.parse(body)
      return input.app_id === 'cli_ok' && input.app_secret === 'secret' ? { code: 0, tenant_access_token: 't-1', expire: 7200 } : { code: 99991663, msg: 'app secret invalid' }
    } },
    'GET /im/v1/chats': { body: { code: 0, data: { items: [{ chat_id: 'oc_1', name: 'Team', description: '' }] } } },
    'POST /im/v1/messages': { body: { code: 0, data: { message_id: 'om_1' } } },
    'GET /docx/v1/documents/doccn1/raw_content': { body: { code: 0, data: { content: 'Hello' } } },
  })
  try {
    const definition = connectorById('feishu')
    const config = { appId: 'cli_ok', appSecret: 'secret', apiBase: api.base }
    assert.equal(await runConnector(definition, config, 'test', {}), 'Feishu: app credentials accepted')
    assert.deepEqual(await runConnector(definition, config, 'list_chats', {}), [{ chat_id: 'oc_1', name: 'Team', description: '' }])
    assert.deepEqual(await runConnector(definition, config, 'send_message', { receive_id: 'oc_1', text: 'Hi' }), { message_id: 'om_1' })
    assert.deepEqual(await runConnector(definition, config, 'read_document', { document_id: 'doccn1' }), { content: 'Hello' })
    // One token is fetched once and reused.
    assert.equal(api.seen.filter((call) => call.url.includes('tenant_access_token')).length, 1)
    assert.equal(api.seen.find((call) => call.url.startsWith('/im/v1/chats')).authorization, 'Bearer t-1')
    const sent = JSON.parse(api.seen.find((call) => call.url.startsWith('/im/v1/messages')).body)
    assert.deepEqual(sent, { receive_id: 'oc_1', msg_type: 'text', content: JSON.stringify({ text: 'Hi' }) })
    await assert.rejects(() => runConnector(definition, { appId: 'cli_ok', appSecret: 'wrong', apiBase: api.base }, 'test', {}), /app secret invalid/)
  } finally {
    await api.close()
  }
})

test('WeCom fetches its token, sends an app message, and lists members', async () => {
  const api = await mockApi({
    'GET /gettoken': { body: (url) => (url.includes('corpid=ww1') && url.includes('corpsecret=s1') ? { errcode: 0, access_token: 'w-1', expires_in: 7200 } : { errcode: 40013, errmsg: 'invalid corpid' }) },
    'POST /message/send': { body: (url, body) => ({ errcode: 0, msgid: 'm-1', invaliduser: '', echo: JSON.parse(body) }) },
    'GET /user/list': { body: { errcode: 0, userlist: [{ userid: 'u1', name: 'Xixi', email: 'x@example.com', mobile: '' }] } },
  })
  try {
    const definition = connectorById('wecom')
    const config = { corpId: 'ww1', corpSecret: 's1', agentId: '1000002', apiBase: api.base }
    assert.equal(await runConnector(definition, config, 'test', {}), 'WeCom: credentials accepted')
    assert.deepEqual(await runConnector(definition, config, 'send_message', { touser: '@all', text: 'Hi' }), { msgid: 'm-1', invaliduser: '' })
    assert.deepEqual(await runConnector(definition, config, 'list_users', {}), [{ userid: 'u1', name: 'Xixi', email: 'x@example.com', mobile: '' }])
    const sent = JSON.parse(api.seen.find((call) => call.url.startsWith('/message/send')).body)
    assert.deepEqual(sent, { touser: '@all', msgtype: 'text', agentid: 1000002, text: { content: 'Hi' } })
    assert.ok(api.seen.find((call) => call.url.startsWith('/message/send')).url.includes('access_token=w-1'))
    await assert.rejects(() => runConnector(definition, { ...config, corpId: 'ww2' }, 'test', {}), /invalid corpid/)
  } finally {
    await api.close()
  }
})

/** A line server that answers a fixed script per connection; enough to drive IMAP and SMTP. */
function scriptServer(scripts) {
  const received = []
  let connection = 0
  const server = net.createServer((socket) => {
    const replies = scripts[Math.min(connection, scripts.length - 1)]
    connection += 1
    socket.setEncoding('utf8')
    let buffer = ''
    let index = 0
    let inData = false
    const next = () => {
      const reply = replies[index]
      if (!reply) {
        socket.end()
        return
      }
      index += 1
      socket.write(reply)
    }
    socket.on('data', (chunk) => {
      buffer += chunk
      let position
      while ((position = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, position)
        buffer = buffer.slice(position + 2)
        received.push(line)
        if (inData) {
          if (line === '.') {
            inData = false
            next()
          }
          continue
        }
        if (line === 'DATA') inData = true
        if (replies[index] !== null) next()
      }
    })
    next()
  })
  return { server, received }
}

test('email lists and reads messages over IMAP and sends over SMTP', async () => {
  const headers = 'Subject: Hello\r\nFrom: sender@example.com\r\nDate: Mon, 1 Jan 2026 00:00:00 +0000\r\n\r\n'
  const fetch = (tag, uid, section, body) => `* 1 FETCH (UID ${uid} BODY[${section}] {${Buffer.byteLength(body)}}\r\n${body})\r\n${tag} OK UID FETCH completed\r\n`
  const imap = scriptServer([
    [
      '* OK ready\r\n',
      'A1 OK LOGIN completed\r\n',
      '* 2 EXISTS\r\nA2 OK [READ-WRITE] SELECT completed\r\n',
      '* SEARCH 11 12\r\nA3 OK SEARCH completed\r\n',
      fetch('F1', 12, 'HEADER.FIELDS (SUBJECT FROM DATE)', headers),
      fetch('F2', 11, 'HEADER.FIELDS (SUBJECT FROM DATE)', headers),
      'A4 OK LOGOUT completed\r\n',
    ],
    [
      '* OK ready\r\n',
      'A1 OK LOGIN completed\r\n',
      '* 2 EXISTS\r\nA2 OK [READ-WRITE] SELECT completed\r\n',
      fetch('F3', 12, 'HEADER.FIELDS (SUBJECT FROM DATE)', headers),
      fetch('F4', 12, 'TEXT', 'body!'),
      'A3 OK LOGOUT completed\r\n',
    ],
    ['* OK ready\r\n', 'A1 OK LOGIN completed\r\n', 'A2 OK LOGOUT completed\r\n'],
  ])
  const smtp = scriptServer([[
    '220 smtp ready\r\n',
    '250-smtp.example.com\r\n250 AUTH LOGIN\r\n',
    '334 VXNlcm5hbWU6\r\n',
    '334 UGFzc3dvcmQ6\r\n',
    '235 accepted\r\n',
    '250 ok\r\n',
    '250 ok\r\n',
    '354 go ahead\r\n',
    '250 queued\r\n',
    '221 bye\r\n',
  ], [
    '220 smtp ready\r\n',
    '250-smtp.example.com\r\n250 AUTH LOGIN\r\n',
    '334 VXNlcm5hbWU6\r\n',
    '334 UGFzc3dvcmQ6\r\n',
    '235 accepted\r\n',
    '221 bye\r\n',
  ]])
  const imapPort = await listen(imap.server)
  const smtpPort = await listen(smtp.server)
  try {
    const definition = connectorById('email')
    const config = {
      imapHost: '127.0.0.1', imapPort: String(imapPort), imapUser: 'me@example.com', imapPassword: 'pw',
      smtpHost: '127.0.0.1', smtpPort: String(smtpPort), smtpUser: 'me@example.com', smtpPassword: 'pw', insecure: true,
    }
    const listed = await runConnector(definition, config, 'list_messages', { limit: 2 })
    assert.deepEqual(listed.map((message) => message.uid), ['12', '11'])
    assert.equal(listed[0].subject, 'Hello')
    assert.equal(listed[0].from, 'sender@example.com')
    assert.ok(imap.received[0].startsWith('A1 LOGIN "me@example.com" "pw"'))
    const read = await runConnector(definition, config, 'read_message', { uid: '12' })
    assert.equal(read.text, 'body!')
    assert.equal(read.subject, 'Hello')
    const sent = await runConnector(definition, config, 'send_mail', { to: 'you@example.com', subject: 'Hi', text: 'Body' })
    assert.deepEqual(sent, { accepted: true, to: 'you@example.com' })
    assert.ok(smtp.received.includes('MAIL FROM:<me@example.com>'))
    assert.ok(smtp.received.includes('RCPT TO:<you@example.com>'))
    assert.ok(smtp.received.includes('bWVAZXhhbXBsZS5jb20='))
    assert.ok(smtp.received.includes('cHc='))
    assert.ok(smtp.received.includes('Subject: Hi'))
    assert.equal(await runConnector(definition, config, 'test', {}), 'Email: IMAP and SMTP accepted')
  } finally {
    await close(imap.server)
    await close(smtp.server)
  }
})
