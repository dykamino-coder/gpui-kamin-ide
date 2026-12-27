// Preserve damaged Bridge-owned settings, but never move an unreadable file.
import { randomUUID } from 'node:crypto'
import { readIfPresent } from './file-state'
import fs from 'node:fs'
import path from 'node:path'
import { warnLog } from '../logging'
import { replaceFile } from './replace-file'

export function readJsonStore<T>(file: string): Record<string, T> {
  const raw = readIfPresent(() => fs.readFileSync(file, 'utf8'))
  if (raw === undefined) return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, T>
    throw new Error('not an object')
  } catch (error) {
    return setAside(file, error)
  }
}

function setAside(file: string, error: unknown): Record<string, never> {
  const kept = file + '.unreadable-' + randomUUID()
  fs.renameSync(file, kept)
  warnLog('Damaged store set aside', { file: path.basename(kept), error: String(error) })
  return {}
}

/** Whole or not at all; a failure is logged and leaves the previous file. */
export function writeJsonStore(file: string, store: Record<string, unknown>): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    replaceFile(file, JSON.stringify(store, null, 2))
  } catch (error) {
    warnLog('Store not written', { file: path.basename(file), error: String(error) })
  }
}
