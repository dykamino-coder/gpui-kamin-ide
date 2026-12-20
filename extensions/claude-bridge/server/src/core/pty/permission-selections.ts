// The permission mode a user picked in a conversation, kept per Bridge token
// for a later cold resume (a wake, a server restart, reopening the chat). One
// store for every engine whose chat mode is a launch setting; it depends on no
// session module, so a driver loads it statically.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { getDataDir } from '../stats/database/lifecycle'

export const selectableClaudeModes = ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions'] as const
export type ClaudeMode = (typeof selectableClaudeModes)[number]
export function isClaudeMode(mode: unknown): mode is ClaudeMode {
  return selectableClaudeModes.some((candidate) => candidate === mode)
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function ownerStore(owner: string) {
  const file = path.join(getDataDir(), 'claude-permission-selections', digest(owner) + '.json')
  let values: Record<string, { id: string; mode: string }>
  try {
    values = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    values = {}
  }
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new Error('The saved Claude permission choices are unreadable.')
  return { file, values }
}

export function restoredClaudeMode(
  owner: string,
  id: string | undefined,
  directory: string,
  canonical: (id: string) => string,
): ClaudeMode | undefined {
  return restoredEngineMode(owner, id, directory, canonical, selectableClaudeModes)
}

export function restoredEngineMode<T extends string>(
  owner: string,
  id: string | undefined,
  directory: string,
  canonical: (id: string) => string,
  modes: readonly T[],
): T | undefined {
  if (!id) return
  const { values } = ownerStore(owner)
  const keyed = values[digest(id)]
  // An inline /resume can share a directory between distinct conversations.
  // Only a confirmed compact chain lets the directory receipt identify its successor.
  const key = Object.hasOwn(values, digest(id)) ? digest(id) : digest(directory)
  if (!Object.hasOwn(values, key)) return
  const entry = values[key]
  if (!entry || typeof entry !== 'object') throw new Error('The saved Claude permission mode is unreadable.')
  if (typeof entry.id !== 'string' || !modes.includes(entry.mode as T))
    throw new Error('The saved Claude permission mode is unreadable.')
  if (keyed || canonical(entry.id) === id) return entry.mode as T
}

/** Saves `mode` for conversation `id` under every key that names it (its
 *  session directory, native ids, aliases), in one atomic write. */
export function retainModeSelection(owner: string, id: string, mode: string, keys: Array<string | undefined>): void {
  const { file, values } = ownerStore(owner)
  for (const key of [...keys, id]) if (key) values[digest(key)] = { id, mode }
  writeSelections(file, values)
}

function writeSelections(file: string, values: ReturnType<typeof ownerStore>['values']) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(values), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

export function forgetClaudeMode(owner: string, id: string): void {
  const { file, values } = ownerStore(owner)
  const group = values[digest(id)]?.id ?? id
  const keys = Object.keys(values).filter((k) => k === digest(id) || values[k]?.id === group)
  if (!keys.length) return
  for (const key of keys) delete values[key]
  writeSelections(file, values)
}
