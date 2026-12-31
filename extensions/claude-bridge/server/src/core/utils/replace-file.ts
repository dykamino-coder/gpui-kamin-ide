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

/** The same without holding the event loop: for what is large or written often. */
export async function replaceFileAsync(file: string, content: string, mode = 0o600): Promise<void> {
  const next = `${file}.${randomUUID()}.tmp`
  try {
    await fs.promises.writeFile(next, content, { mode, flag: 'wx' })
    await fs.promises.rename(next, file)
  } catch (error) {
    await fs.promises.rm(next, { force: true })
    throw error
  }
}
