// The bytes a transcript repair replaced (jsonl-repair.ts), kept beside the
// transcript for a manual recovery. A tail can be 16 MB, and a chat that is
// repaired often would collect one per resume: only the newest ones stay.
import fs from 'node:fs/promises'
import path from 'node:path'
import { warnLog } from '../logging'

const KEPT = 2
const TAIL = /^\.bak-(\d+)-tail-\d+$/

/** The backup's path, or null when it could not be written whole. */
export async function backUpTail(jsonlPath: string, start: number, bytes: Buffer): Promise<string | null> {
  const backup = `${jsonlPath}.bak-${Date.now()}-tail-${start}`
  try {
    await fs.writeFile(backup, bytes)
    return backup
  } catch (error) {
    warnLog('repairJsonl backup failed; skipping repair to avoid data loss', { jsonlPath, error: String(error) })
    await fs.rm(backup, { force: true }).catch(() => undefined)
    return null
  }
}

/** After a finished repair: drops the transcript's backups older than the last two. */
export async function dropOldTails(jsonlPath: string): Promise<void> {
  const dir = path.dirname(jsonlPath)
  const name = path.basename(jsonlPath)
  try {
    const tails = (await fs.readdir(dir)).flatMap((file) => {
      const at = file.startsWith(name) && TAIL.exec(file.slice(name.length))
      return at ? [{ file, at: Number(at[1]) }] : []
    })
    tails.sort((a, b) => b.at - a.at)
    await Promise.all(tails.slice(KEPT).map(({ file }) => fs.rm(path.join(dir, file), { force: true })))
  } catch (error) {
    warnLog('repairJsonl: old backups were not removed', { jsonlPath, error: String(error) })
  }
}
