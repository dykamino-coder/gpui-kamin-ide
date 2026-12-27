// Preserve damaged Bridge-owned settings, but never move an unreadable file.
import { randomUUID } from 'node:crypto'
import { readIfPresent } from './file-state'
import fs from 'node:fs'
import path from 'node:path'
import { warnLog } from '../logging'
import { replaceFile } from './replace-file'

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Only parsing happens here. A failed read must never enter recovery. */
export function decodeSetting(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

export function readSettingFile<T>(
  file: string,
  valid: (value: unknown) => value is T,
  salvage?: (value: unknown) => T | undefined,
): T | undefined {
  const raw = readIfPresent(() => fs.readFileSync(file, 'utf8'))
  if (raw === undefined) return
  const value = decodeSetting(raw)
  if (valid(value)) return value
  const kept = file + '.unreadable-' + randomUUID()
  const recovered = salvage?.(value)
  if (recovered === undefined) fs.renameSync(file, kept)
  else {
    // A failed repair must leave a readable queue for the next attempt.
    fs.copyFileSync(file, kept, fs.constants.COPYFILE_EXCL)
    replaceFile(file, JSON.stringify(recovered))
  }
  warnLog('Damaged settings set aside', { file: path.basename(kept) })
  return recovered
}

export function readJsonStore<T>(file: string): Record<string, T> {
  return (readSettingFile(file, isObject) ?? {}) as Record<string, T>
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
