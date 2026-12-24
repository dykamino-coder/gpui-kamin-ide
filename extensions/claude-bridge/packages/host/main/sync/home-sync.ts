// The user's choice about what this client uploads of `~/.claude` and of each
// project's `.claude` to the Bridge server (sync-client.ts): the whole upload
// on or off, and which categories it carries. Every upload path goes through
// publishSync, which reads this choice at the moment it collects the files. A
// category that is off is sent empty (a map) or absent (a file), so the server
// replaces its earlier copy instead of keeping it.
import fs from 'node:fs'
import path from 'node:path'
import type { SyncProjectData, SyncUserData } from '../../shared/sync-types'

export const HOME_SYNC_CATEGORIES = [
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
  { id: 'commands', label: 'Commands' },
  { id: 'rules', label: 'Rules' },
  { id: 'instructions', label: 'CLAUDE.md and AGENTS.md' },
  { id: 'settings', label: "settings.json (hooks, permissions) and the project's .claude.json" },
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
  setSection(key: string, value: unknown): void
}

/** The client's own file beside its config (`home-sync.json` in its storage). */
export function fileHomeSyncStore(storageDir: string): HomeSyncStore {
  const file = path.join(storageDir, 'home-sync.json')
  const read = (): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return {
    section: key => read()[key],
    setSection: (key, value) => {
      fs.mkdirSync(storageDir, { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ ...read(), [key]: value }, null, 2))
    },
  }
}

const KEY = 'homeSync'
const IDS: ReadonlySet<string> = new Set(HOME_SYNC_CATEGORIES.map(category => category.id))
let store: HomeSyncStore | null = null

export function bindHomeSyncStore(next: HomeSyncStore | null): void {
  store = next
}

/** The stored choice; anything unreadable counts as the default (all on). */
export function homeSyncSettings(): HomeSyncSettings {
  const raw = (store?.section(KEY) ?? {}) as Partial<Record<keyof HomeSyncSettings, unknown>>
  const off = Array.isArray(raw.off) ? raw.off.filter((id): id is HomeSyncCategory => IDS.has(id as string)) : []
  return { enabled: raw.enabled !== false, off: [...new Set(off)], noticeShown: raw.noticeShown === true }
}

export function saveHomeSyncSettings(next: HomeSyncSettings): void {
  store?.setSection(KEY, next)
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
