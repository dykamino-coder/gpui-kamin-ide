import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configurationTransaction } from './configuration-transaction'

const validate = vi.fn((_token: string, project: string, _roots: unknown) => {
  if (project === '/rejected') throw new Error('rejected project')
})
vi.mock('../pty/engine-drivers', () => ({
  engineDrivers: () => [{ id: 'antigravity', userConfiguration: { validate } }],
}))
vi.mock('../engine/engine-enablement', () => ({ engineEnabled: () => true }))
vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn() }))

const roots: string[] = []
afterEach(() => {
  validate.mockClear()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

async function publish(token: string, files: Record<string, string>, project?: string) {
  const transaction = await configurationTransaction(token, project)
  try {
    for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(transaction.directory, name), value)
    await transaction.commit()
    return transaction.configurationErrors
  } finally {
    transaction.dispose()
  }
}

describe('configuration verdicts', () => {
  it('re-checks only projects whose user or project content changed and keeps reporting standing rejections', async () => {
    const root = testDirectorySync(path.join(os.tmpdir(), 'config-verdicts-'))
    roots.push(root)
    vi.stubEnv('BRIDGE_SYNC_BASE', root)
    const token = 'fedcba9876543210'
    for (const project of ['/a', '/b', '/rejected'])
      await publish(token, { 'settings.json': project, '_projectPath.txt': project }, project)
    validate.mockClear()

    const first = await publish(token, { 'CLAUDE.md': 'one' })
    expect(validate).toHaveBeenCalledTimes(4) // user-only plus three projects
    expect(first).toEqual([{ engine: 'antigravity', projectPath: '/rejected', error: 'Error: rejected project' }])

    validate.mockClear()
    const repeated = await publish(token, { 'CLAUDE.md': 'one' })
    expect(validate).not.toHaveBeenCalled()
    expect(repeated).toEqual(first)

    // A project upload checks that project once; the next user upload reuses it.
    validate.mockClear()
    await publish(token, { 'settings.json': 'changed', '_projectPath.txt': '/b' }, '/b')
    expect(validate.mock.calls.map((call) => call[1])).toEqual(['/b'])
    validate.mockClear()
    await publish(token, { 'CLAUDE.md': 'one' })
    expect(validate).not.toHaveBeenCalled()

    validate.mockClear()
    await publish(token, { 'CLAUDE.md': 'two' })
    expect(validate).toHaveBeenCalledTimes(4)
  })
})
