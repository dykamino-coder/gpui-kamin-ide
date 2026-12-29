// Where `kamin-search` (crates/search) is: the extension host searches and watches with it,
// the main process of KaminIDE watches.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The binary next to the bundled `rg.exe`; Windows only unless configured. */
export function findWarmSearch(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath, platform = process.platform): string | null {
  if (env.KAMIN_SEARCH === '0') return null
  if (env.KAMIN_SEARCH_PATH) return existsSync(env.KAMIN_SEARCH_PATH) ? env.KAMIN_SEARCH_PATH : null
  if (platform !== 'win32') return null
  const hostDir = dirname(execPath)
  for (const candidate of [join(hostDir, '..', 'kamin-search.exe'), join(hostDir, 'kamin-search.exe')]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}
