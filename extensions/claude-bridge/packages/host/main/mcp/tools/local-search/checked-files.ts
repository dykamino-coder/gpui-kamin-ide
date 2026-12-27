// Keep the small-tree walk and its ignore rules. Only paths admitted by
// the walker (at most its entry budget) wait here for Read decisions.
// Reuse the original deadline and byte budget when opening those files.
import { visiblePaths, type DenyPath } from '../file-order'
import { STAT_CONCURRENCY } from '../fs-shared'
import { WalkAbort } from './walk'

export async function checkFiles<T>(
  files: string[], denied: DenyPath, signal: AbortSignal | undefined, deadline: number,
  read: (file: string) => void, result: () => T,
): Promise<T | null> {
  try {
    for (let i = 0; i < files.length; i += STAT_CONCURRENCY) {
      if (performance.now() > deadline) return null
      const group = files.slice(i, i + STAT_CONCURRENCY)
      for (const file of await visiblePaths(group, denied, signal)) read(file)
    }
    return result()
  } catch (error) {
    if (error instanceof WalkAbort) return null
    throw error
  }
}
