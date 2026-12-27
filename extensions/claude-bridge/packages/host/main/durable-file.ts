// State files are replaced whole or not at all, and an unreadable file is an
// error, never an empty state that the next write would save over it.
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'

/** Writes through a unique temporary file, fsync and rename. On failure the
 * previous file is untouched and no temporary file is left. Throws. */
export function writeFileDurably(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const descriptor = fs.openSync(temporary, 'wx', 0o600)
    try { fs.writeFileSync(descriptor, data, 'utf-8'); fs.fsyncSync(descriptor) }
    finally { fs.closeSync(descriptor) }
    fs.renameSync(temporary, file)
    if (process.platform !== 'win32') {
      const directory = fs.openSync(path.dirname(file), 'r')
      try { fs.fsyncSync(directory) } finally { fs.closeSync(directory) }
    }
  } finally {
    try { fs.rmSync(temporary, { force: true }) } catch { /* the rename already moved it */ }
  }
}

export class UnreadableStateError extends Error {
  /** `damaged`: it was read, and what is in it is no state. */
  constructor(readonly file: string, cause: unknown, readonly damaged = false) {
    super(`${path.basename(file)} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = 'UnreadableStateError'
  }
}

/** The parsed file, or undefined when it does not exist. Any other failure
 * (permissions, I/O, invalid JSON) throws UnreadableStateError. */
export function readJsonFile(file: string): unknown {
  let raw: string
  try { raw = fs.readFileSync(file, 'utf-8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new UnreadableStateError(file, error)
  }
  return parseState(file, raw)
}

export function parseState(file: string, raw: string): unknown {
  // An editor on Windows may put a byte order mark before the text.
  // The parser quotes the text around the error, and a file may hold secrets.
  try { return JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { throw new UnreadableStateError(file, new Error('it is not valid JSON'), true) }
}

/** Moves an unreadable file aside (kept as evidence) so a later write cannot
 * replace it silently. Returns the new name, or undefined if it could not move. */
export function keepUnreadable(file: string): string | undefined
export function keepUnreadable(file: string, asyncMove: true): Promise<void>
export function keepUnreadable(file: string, asyncMove = false) {
  const target = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`
  if (asyncMove) return fs.promises.rename(file, target).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('the unreadable file could not be moved aside')
  })
  try { fs.renameSync(file, target); return target } catch { return undefined }
}
