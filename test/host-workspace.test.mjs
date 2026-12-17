import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProject } from '../src/host/workspace.js'

test('owned projects register once and never follow paths or symlinks out of bot home', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xixi-workspace-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const rows = []
  const registry = { list: () => rows, create(path, title) {
    const row = { id: 'w1', title, path }
    rows.push(row)
    return row
  } }
  const result = await createProject(registry, '周报 2026', root)
  assert.equal(result.path, join(root, '周报 2026'))
  assert.deepEqual(await createProject(registry, '周报 2026', root), result)
  await symlink(tmpdir(), join(root, 'escape'))
  for (const name of ['escape', '..', '../etc', '/tmp', 'a/b', 'x\0b', '']) await assert.rejects(createProject(registry, name, root))
  assert.equal(rows.length, 1)
})
