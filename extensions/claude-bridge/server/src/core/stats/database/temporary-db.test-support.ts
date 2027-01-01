// Тянет logging → потоковый прокси → @peculiar/x509 → tsyringe (нужен reflect).
import 'reflect-metadata'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, vi } from 'vitest'

// A real DuckDB in a data directory of its own. The modules are loaded after
// the directory is known: import the others of this folder in `beforeAll`.

let dir = ''
export let lifecycle: typeof import('./lifecycle')

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'stats-db-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lifecycle = await import('./lifecycle')
  await lifecycle.initStatsDb()
})
afterAll(async () => {
  await lifecycle.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})
