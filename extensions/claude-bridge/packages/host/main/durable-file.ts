// State files are replaced whole or not at all, and an unreadable file is an
// error, never an empty state that the next write would save over it.
import fs from 'fs'
import path from 'path'
import { retryHeld } from '../move-folder'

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

/** Preserve damaged content before replacing the file. */
export async function keepUnreadable(file: string) {
  const target = file + '.unreadable-' + new Date().toISOString().replace(/[:.]/g, '-')
  try {
    await retryHeld(() => fs.promises.rename(file, target))
    return target
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('the unreadable file could not be moved aside', { cause: error })
    return undefined
  }
}
