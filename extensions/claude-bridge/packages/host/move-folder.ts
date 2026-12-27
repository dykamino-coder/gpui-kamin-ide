import fs from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

/** Windows may deny replacement or deletion while another program has
 * the file open. Retry in the same queue position and preserve the OS error. */
export async function retryHeld<T>(operation: () => Promise<T>, timeout = 2000, vacant?: string): Promise<T> {
  const deadline = performance.now() + timeout
  for (let wait = 10; ; wait = Math.min(wait * 2, 256)) {
    try { return await operation() }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || !code || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw error
      // Renaming a folder onto an existing destination gives the same codes.
      if (vacant && await fs.lstat(vacant).then(() => true, e => e.code !== 'ENOENT')) throw error
      const left = deadline - performance.now()
      if (left <= 0) throw error
      await delay(Math.min(left, wait))
    }
  }
}

export function moveFolder(from: string, to: string): Promise<void> {
  return retryHeld(() => fs.rename(from, to), 5000, to)
}
