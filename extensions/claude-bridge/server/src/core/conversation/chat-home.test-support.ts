import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'

// The home and the data directory of a test, empty at its start: nothing of
// the owner's profile is read or written.

const at = vi.hoisted(() => ({ data: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => at.data }))

export let home = ''
/** The data directory of the server, in that home. */
export let dataDir = ''

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-home-'))
  at.data = dataDir = path.join(home, 'data')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})
