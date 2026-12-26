// Transformed modules are kept between runs. A run's own home is new every
// time (setup.mjs), so a cache in it was always empty, and a test that loads
// the server spent most of its time on transforming the same files again. The
// cache holds only code: its keys are made of the file, its text and the config.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UNUSED_MS = 14 * 24 * 60 * 60 * 1000

/** Vitest options of one app; entries not written for two weeks are removed. */
export function moduleCache(app) {
  const directory = fileURLToPath(new URL(`../../.test-cache/${app}`, import.meta.url))
  const oldest = Date.now() - UNUSED_MS
  try {
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name)
      if (fs.statSync(file).mtimeMs < oldest) fs.rmSync(file, { force: true, recursive: true })
    }
  } catch {
    /* No cache yet, or another run is removing the same entries. */
  }
  return { fsModuleCache: true, fsModuleCachePath: directory }
}
