// A small JSON object kept in one file of the server's data. A file that cannot
// be read is not an empty store: it is moved aside, so that the next write does
// not replace what it held.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { warnLog } from '../logging'

export function readJsonStore<T>(file: string): Record<string, T> {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    return setAside(file, error)
  }
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, T>
    throw new Error('not an object')
  } catch (error) {
    return setAside(file, error)
  }
}

function setAside(file: string, error: unknown): Record<string, never> {
  const kept = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`
  try {
    fs.renameSync(file, kept)
    warnLog('Store unreadable; kept aside', { file: path.basename(kept), error: String(error) })
  } catch (failure) {
    warnLog('Store unreadable', { file: path.basename(file), error: String(error), failure: String(failure) })
  }
  return {}
}

/** Whole or not at all; a failure is logged and leaves the previous file. */
export function writeJsonStore(file: string, store: Record<string, unknown>): void {
  const next = `${file}.${randomUUID()}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(next, JSON.stringify(store, null, 2), { mode: 0o600 })
    fs.renameSync(next, file)
  } catch (error) {
    fs.rmSync(next, { force: true })
    warnLog('Store not written', { file: path.basename(file), error: String(error) })
  }
}
