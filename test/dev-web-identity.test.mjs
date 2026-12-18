import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchesDevWeb } from '../scripts/dev-web.mjs'

const marker = { tmpDir: '/tmp/Test DSH', port: 0, dshBin: '/tmp/dsh/node_modules/.bin/dsh',
  pid: 123, processStartedAt: 'Fri Dec 18 10:00:00 2026' }
const args = ' web --patch /tmp/Test DSH/mock.patch.yml --no-open --port 0'
const npm = 'node ' + marker.dshBin + args

test('isolated dev web recognizes both npm paths and the desktop CLI with spaces', () => {
  for (const command of [npm, 'node /tmp/node_modules/@deepseek-ai/dsh/lib/bin.js' + args,
    '/Applications/DeepSeek Harness.app/node /app/dsh-desktop-host/lib/cli.js' + args]) {
    assert.equal(matchesDevWeb(123, marker, command, marker.processStartedAt), true)
  }
})

test('refuse a reused PID, unknown start time, unrelated process or another DSH instance', () => {
  assert.equal(matchesDevWeb(456, marker, npm, marker.processStartedAt), false)
  for (const started of [null, undefined, 'tomorrow']) assert.equal(matchesDevWeb(123, marker, npm, started), false)
  for (const command of [npm + ' --debug', npm.replace('Test DSH', 'Other DSH'),
    npm.replace('port 0', 'port 1'), 'node other.js' + args, 'node /app/dsh-desktop-host/lib/cli.js web']) {
    assert.equal(matchesDevWeb(123, marker, command, marker.processStartedAt), false)
  }
})
