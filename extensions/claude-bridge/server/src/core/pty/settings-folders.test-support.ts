import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'

// The folders Bridge makes the settings of a session from, empty at the start
// of a test: the home, and what the client synced for the user and the project.

const folders = vi.hoisted(() => ({ home: '', user: '', project: '' }))
export { folders }
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  const mocked = { ...actual, homedir: () => folders.home }
  return { ...mocked, default: mocked }
})
vi.mock('../sync/storage', () => ({
  getUserSyncDir: () => folders.user,
  getProjectSyncDir: () => folders.project,
}))

const temporary: string[] = []
export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(process.getBuiltinModule('os').tmpdir(), 'bridge-settings-'))
  temporary.push(dir)
  return dir
}

export function write(root: string, relativePath: string, content: string): void {
  const target = path.join(root, relativePath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf-8')
}

/** The folder of the session itself. */
export let settingsDir = ''

beforeEach(() => {
  const root = tempDir()
  folders.home = path.join(root, 'home')
  folders.user = path.join(root, 'user')
  folders.project = path.join(root, 'project')
  settingsDir = path.join(root, 'session')
  fs.mkdirSync(folders.home)
  fs.mkdirSync(settingsDir)
})
afterEach(() => {
  for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
