import { mkdir, realpath, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { botHomeDirectory } from './config.js'

// A model may pick a project name, never a path on the owner's machine.
export async function createProject(registry, title, home = botHomeDirectory()) {
  const name = typeof title === 'string' ? title.trim().normalize('NFC') : ''
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(name) || name.endsWith('.')) {
    throw new Error('Choose a short project name without path separators')
  }
  const root = await realpath(home)
  const path = join(root, name)
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error('Invalid project directory')
  const workspace = registry.list().find(row => row.path === path) ?? await registry.create(path, name)
  return { id: String(workspace.id), title: workspace.title, path: workspace.path }
}
