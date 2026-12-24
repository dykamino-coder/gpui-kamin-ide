// A repeated identical settings upload: no copy of the tree and no file read;
// a different upload or a tree changed on disk still goes the full way.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configurationTransaction } from './configuration-transaction'

const validate = vi.fn((_token: string, project: string, _roots: unknown) => {
  if (project === '/rejected') throw new Error('rejected project')
})
vi.mock('../pty/engine-drivers', () => ({
  engineDrivers: () => [{ id: 'antigravity', userConfiguration: { validate } }],
}))
vi.mock('../engine/engine-enablement', () => ({ engineEnabled: () => true }))
vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn() }))

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'config-delta-'))
  vi.stubEnv('BRIDGE_SYNC_BASE', root)
})
afterEach(() => {
  vi.restoreAllMocks()
  validate.mockClear()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const token = '0123456789abcdef'

/** One upload as the sync routes run it: writes only when the transaction asks for them. */
async function upload(files: Record<string, string>, project?: string) {
  const digest = JSON.stringify([project ?? null, files])
  const transaction = await configurationTransaction(token, project, digest)
  try {
    if (!transaction.unchanged)
      for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(transaction.directory, name), value)
    const changed = await transaction.commit()
    return {
      changed,
      unchanged: transaction.unchanged,
      errors: transaction.configurationErrors,
      revision: transaction.revision,
    }
  } finally {
    transaction.dispose()
  }
}

/** Every file read and every tree copy from here on. */
function count() {
  const reads = vi.spyOn(fsp, 'readFile')
  const copies = vi.spyOn(fsp, 'cp')
  return () => ({ reads: reads.mock.calls.length, copies: copies.mock.calls.length })
}

describe('repeated settings synchronisation', () => {
  it('neither copies nor reads the tree for an identical upload, and reports the standing verdicts', async () => {
    for (const project of ['/a', '/rejected'])
      await upload({ 'settings.json': project, '_projectPath.txt': project }, project)
    const files = { 'CLAUDE.md': 'one', 'settings.json': '{}' }
    const first = await upload(files)
    expect(first.changed).toBe(true)
    const spent = count()
    const again = await upload(files)
    expect(again.unchanged).toBe(true)
    expect(again.changed).toBe(false)
    expect(again.errors).toEqual(first.errors)
    expect(spent()).toEqual({ reads: 0, copies: 0 })
    // The project uploads are just as cheap when repeated.
    const project = await upload({ 'settings.json': '/a', '_projectPath.txt': '/a' }, '/a')
    expect(project.unchanged).toBe(true)
    expect(spent()).toEqual({ reads: 0, copies: 0 })
  })

  it('shares the merged identity across routes and invalidates either changed source', async () => {
    const project = { '_projectPath.txt': '/a', 'settings.json': 'one' }
    const user = { 'CLAUDE.md': 'first' }
    await upload(user)
    const first = (await upload(project, '/a')).revision('/a')
    expect(first).toBeDefined()
    const repeated = await upload(user)
    expect(repeated.revision('/a')).toBe(first)
    expect(repeated.revision('/missing')).toBeUndefined()
    const second = (await upload({ ...project, 'settings.json': 'two' }, '/a')).revision('/a')
    expect(second).not.toBe(first)
    expect((await upload({ 'CLAUDE.md': 'second' })).revision('/a')).not.toBe(second)
  })

  it('takes the full way for another upload and for a tree changed on disk since', async () => {
    const files = { 'CLAUDE.md': 'one' }
    await upload(files)
    expect((await upload({ 'CLAUDE.md': 'two' })).changed).toBe(true)
    // Someone changed the published tree: the same upload must restore it.
    await upload(files)
    const published = path.join(root, 'users', token, 'CLAUDE.md')
    const target = fs.existsSync(published) ? published : findFile(root, 'CLAUDE.md')
    fs.writeFileSync(target, 'edited on disk')
    const spent = count()
    const repaired = await upload(files)
    // The full way: a copy, and the changed file read.
    expect(spent().copies).toBe(1)
    expect(spent().reads).toBeGreaterThan(0)
    expect(repaired.unchanged).toBe(false)
    expect(repaired.changed).toBe(true)
    expect(fs.readFileSync(target, 'utf8')).toBe('one')
  })
})

function findFile(dir: string, name: string): string {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isFile() && entry.name === name && !file.includes('.candidate-')) return file
    if (entry.isDirectory()) {
      const found = findFile(file, name)
      if (found) return found
    }
  }
  return ''
}
