import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
test('the public package ships the DSH bundle, private desktop bootstrap and attribution', () => {
  assert.equal(manifest.name, 'dsh-xixi-bot')
  assert.equal(manifest.license, 'Apache-2.0')
  assert.notEqual(manifest.private, true)
  assert.equal(manifest.publishConfig.access, 'public')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  const required = [manifest.dsh.bundle.patch, ...Object.values(manifest.exports),
    'scripts/provision-ubuntu.sh', 'src/host/askpass.cjs', 'src/host/desktop-bridge.py',
    'src/host/home.html', 'assets/xixi/LICENSE-YunYueSama.txt', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']
  for (const path of required) {
    const file = path.replace(/^\.\//, '')
    if (file === 'package.json') continue
    assert.ok(manifest.files.some(entry => entry === file || file.startsWith(entry + '/')), file)
    for (const language of ['zh', 'en']) {
      assert.ok(readFileSync(new URL('../' + file.replace('*', language), import.meta.url)).length, file)
    }
  }
})
