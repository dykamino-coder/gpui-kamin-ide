// The user's choice about what this client uploads of `~/.kbridge` and of each
// project's `.claude` to the Bridge server (sync-client.ts): the whole upload
// on or off, and which categories it carries. Every upload path goes through
// publishSync, which reads this choice at the moment it collects the files. A
// category that is off is sent empty (a map) or absent (a file), so the server
// replaces its earlier copy instead of keeping it.
import path from 'node:path'
import { SettingsFile } from '../settings-file'
import type { SyncProjectData, SyncUserData } from '@kamin/bridge-contracts/sync-types'

export const HOME_SYNC_CATEGORIES = [
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
  { id: 'commands', label: 'Commands' },
  { id: 'rules', label: 'Rules' },
  { id: 'instructions', label: 'CLAUDE.md and AGENTS.md' },
  { id: 'settings', label: "Hooks, status line and the project's settings" },
  { id: 'plugins', label: 'Plugins and their hooks' },
] as const

export type HomeSyncCategory = (typeof HOME_SYNC_CATEGORIES)[number]['id']

export interface HomeSyncSettings {
  enabled: boolean
  /** Categories left out of every upload. */
  off: HomeSyncCategory[]
  /** The one-time explanation was shown. */
  noticeShown: boolean
}

/** Where the choice is kept. */
export interface HomeSyncStore {
  section(key: string): unknown
  whenFree?(): HomeSyncSettings | Promise<HomeSyncSettings | undefined>
  setSection(key: string, value: unknown): void | Promise<boolean>
}

/** The client's own file beside its config (`home-sync.json` in its storage). */
export function fileHomeSyncStore(storageDir: string): HomeSyncStore {
  const file = new SettingsFile(path.join(storageDir, 'home-sync.json'),
    'Nothing is uploaded until you choose again in Customize → Synced data.')
  // The user may have switched the upload off: a choice that cannot be read is
  // never the default (all on).
  const read = (stored = file.read()): Record<string, unknown> => {
    if (stored !== 'unreadable') return stored ?? {}
    const off = { [KEY]: { enabled: false } }
    if (!file.blocked) void file.write(off)
    return off
  }
  return {
    section: key => read()[key],
    whenFree() {
      const stored = file.readWhenFree()
      const decode = (value: ReturnType<SettingsFile['read']>) => settings(read(value ?? {})[KEY])
      return stored instanceof Promise
        ? stored.then(value => value === 'unreadable' && file.blocked ? undefined : decode(value))
        : decode(stored)
    },
    setSection: (key, value) => file.write({ ...read(), [key]: value }),
  }
}

const KEY = 'homeSync'
const IDS: ReadonlySet<string> = new Set(HOME_SYNC_CATEGORIES.map(category => category.id))
let store: HomeSyncStore | null = null

export function bindHomeSyncStore(next: HomeSyncStore | null): void {
  store = next
}

/** The stored choice; without one everything is on. */
export function homeSyncSettings(): HomeSyncSettings {
  return settings(store?.section(KEY))
}

/** A lock is neither consent to upload nor a request to remove the server copy. */
export function readHomeSync() {
  return store?.whenFree ? store.whenFree() : homeSyncSettings()
}

function settings(value: unknown): HomeSyncSettings {
  const raw = (value ?? {}) as Partial<Record<keyof HomeSyncSettings, unknown>>
  const off = Array.isArray(raw.off) ? raw.off.filter((id): id is HomeSyncCategory => IDS.has(id as string)) : []
  return { enabled: raw.enabled !== false, off: [...new Set(off)], noticeShown: raw.noticeShown === true }
}

export function saveHomeSyncSettings(next: HomeSyncSettings): void | Promise<boolean> {
  return store?.setSection(KEY, next)
}

/** The upload without the categories that are off. */
export function withoutDisabled<T extends SyncUserData | SyncProjectData>(data: T, off: readonly HomeSyncCategory[]): T {
  if (!off.length) return data
  const drop = new Set<string>(off)
  const out = { ...data } as Partial<SyncUserData & SyncProjectData>
  if (drop.has('agents')) out.agents = {}
  if (drop.has('skills')) out.skills = {}
  if (drop.has('commands')) out.commands = {}
  if (drop.has('rules')) out.rules = {}
  if (drop.has('instructions')) {
    delete out.claudeMd
    delete out.agentsMd
    delete out.dotClaudeMd
    delete out.dotAgentsMd
  }
  if (drop.has('settings')) {
    delete out.settings
    delete out.localSettings
    delete out.allowedHooks
    delete out.claudeJson
  }
  if (drop.has('plugins')) {
    out.plugins = {}
    out.toolHookPlugins = []
  }
  if (out.componentSources) {
    out.componentSources = Object.fromEntries(
      Object.entries(out.componentSources).filter(([file]) => !drop.has(file.split('/')[0] ?? '')),
    )
  }
  return out as T
}
