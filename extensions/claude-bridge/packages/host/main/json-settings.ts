import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** Only a missing file allows starting from empty settings. Never include
 * parser excerpts from a private file in a renderer error. */
export function readJsonObject(file: string): Record<string, any> {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* report only the file name below */ }
  throw new Error('Expected a JSON object in ' + path.basename(file))
}

/** Write beside the resolved file so a linked settings file stays linked. */
export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const target = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.realpathSync(file) : file
  const tmp = target + '.' + randomUUID() + '.tmp'
  const json = JSON.stringify(value, null, 2)
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try { fs.writeFileSync(fd, json) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, target)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* preserve original error */ }
    throw error
  }
}
