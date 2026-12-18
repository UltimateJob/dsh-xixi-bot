#!/usr/bin/env node
// Build the tarball, market index and checksums together. The only stdout is
// the tarball path so CI can pass it directly to check-compat.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const options = { cwd: root, encoding: 'utf8' }
const commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], options).trim()
const source = mkdtempSync(join(tmpdir(), 'xixi-src-'))
const out = mkdtempSync(join(tmpdir(), 'xixi-release-'))
try {
  const archive = join(out, 'source.tar')
  execFileSync('git', ['archive', '--format=tar', '--output', archive, commit], options)
  const run = (bin, ...args) => execFileSync(bin, args, { cwd: source, encoding: 'utf8' })
  run('tar', '-xf', archive)
  rmSync(archive)
  run(process.execPath, 'scripts/build-client.mjs', '--check')
  const [pkg] = JSON.parse(run('npm', 'pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', out))
  assert.equal(pkg.name, 'dsh-xixi-bot')
  assert.equal(pkg.filename, 'dsh-xixi-bot-' + pkg.version + '.tgz')
  const tarball = join(out, pkg.filename)
  const files = new Set(run('tar', '-tzf', tarball).trim().split('\n'))
  const tracked = execFileSync('git', ['ls-tree', '-r', '--name-only', commit, '--', 'src', 'assets', 'locale'], options)
  for (const file of ['package.json', 'index.js', 'tools.js', 'connector-tools.js', 'client.js', 'icon.png',
    'cordis.patch.yml', 'scripts/provision-ubuntu.sh', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md',
    ...tracked.trim().split('\n')]) assert.ok(files.has('package/' + file), 'Missing from tarball: ' + file)
  for (const file of files) {
    assert.match(file, /^package\//)
    assert.doesNotMatch(file, /(?:^|\/)(?:\.|node_modules\/|test\/)|\.(?:pem|key|log)$/i)
  }
  // The generator resolves Git objects relative to its own directory.
  const generator = 'scripts/generate-index.mjs'
  assert.ok(readFileSync(join(root, generator)).equals(readFileSync(join(source, generator))),
    'Commit the index generator before staging a release')
  const index = execFileSync(process.execPath, [join(root, generator), '--commit', commit,
    '--version', pkg.version], options)
  const [entry] = JSON.parse(index).plugins
  assert.equal(entry.name, pkg.name)
  assert.equal(entry.versions[0].source.commit, commit)
  writeFileSync(join(out, 'index.json'), index)
  const sums = [pkg.filename, 'index.json'].map(file =>
    createHash('sha256').update(readFileSync(join(out, file))).digest('hex') + '  ' + file + '\n')
  writeFileSync(join(out, 'SHA256SUMS'), sums.join(''))
  console.log(tarball)
} catch (error) {
  rmSync(out, { recursive: true, force: true })
  throw error
} finally {
  rmSync(source, { recursive: true, force: true })
}
