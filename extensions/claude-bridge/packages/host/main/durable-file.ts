// State files are replaced whole or not at all, and an unreadable file is an
// error, never an empty state that the next write would save over it.
import fs from 'fs'
import path from 'path'
import { retryHeld } from '@kamin/bridge-client/node'
import { errorText } from '@kamin/bridge-contracts/error-text'

export class UnreadableStateError extends Error {
  /** `damaged`: it was read, and what is in it is no state. */
  constructor(readonly file: string, cause: unknown, readonly damaged = false) {
    super(`${path.basename(file)} could not be read: ${errorText(cause)}`)
    this.code = (cause as NodeJS.ErrnoException | null)?.code
    this.name = 'UnreadableStateError'
  }
  readonly code?: string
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

/** Keep the original bytes for rollback. Only absence permits a fresh start. */
export async function readStateText(file: string): Promise<string | undefined> {
  try { return await fs.promises.readFile(file, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Inside the file queue. Never move a locked file or write over a failed backup. */
export async function readForUpdate<T>(file: string, decode: (value: unknown) => T): Promise<T | undefined> {
  const raw = await readStateText(file)
  if (raw === undefined) return undefined
  try { return decode(parseState(file, raw)) } catch (error) {
    if (!(error instanceof UnreadableStateError && error.damaged)) throw error
    const kept = await keepUnreadable(file)
    if (kept) {
      const message = `KBridge could not read ${path.basename(file)}. The original was kept as ${path.basename(kept)}.`
      console.warn('[bridge]', message)
      void import('../human-window').then(({ humanWindow }) => humanWindow.showWarningMessage(message)).catch(() => {})
    }
    return undefined
  }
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
