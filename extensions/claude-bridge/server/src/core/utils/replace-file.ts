import { randomUUID } from 'node:crypto'
import fs from 'node:fs'

/** Whole or not at all: a reader sees the old content or the new one, and a
 *  failed write leaves the old file and nothing beside it. The folder must be there. */
export function replaceFile(file: string, content: string, mode = 0o600): void {
  const next = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(next, content, { mode })
    fs.renameSync(next, file)
  } catch (error) {
    fs.rmSync(next, { force: true })
    throw error
  }
}
