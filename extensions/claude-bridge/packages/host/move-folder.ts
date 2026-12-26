import fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

/** Renames a folder. Windows refuses while another program has one of its files
 *  open, and a virus scanner opens each new file for a moment. Nothing tells when
 *  it is done, so this tries again, for five seconds in all. */
export async function moveFolder(from: string, to: string): Promise<void> {
  for (let wait = 10; ; wait *= 2) {
    try {
      return await fs.promises.rename(from, to)
    } catch (error) {
      const held = ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
      // It gives the same codes when there is something at `to`.
      if (process.platform !== 'win32' || !held || wait > 2560 || fs.lstatSync(to, { throwIfNoEntry: false })) throw error
    }
    await delay(wait)
  }
}
