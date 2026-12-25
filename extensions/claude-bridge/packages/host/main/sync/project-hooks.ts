// Hooks of a project: `.claude/settings.json`, which comes with the repository,
// and `settings.local.json`. Anyone who can change the repository writes them,
// and they run on this machine, so they are published only once allowed.
import fs from 'node:fs/promises'
import path from 'node:path'
import { projectClaudeDir } from '../bridge-home'
import type { HookSettings } from '../plugins/hook-declarations'
import { filterApprovedHooks } from './plugin-hooks'

const OWNER = 'project:'
const FILES = ['settings.json', 'settings.local.json']

/** The project's name in the approval store: one per folder, however it was typed. */
export function projectHookOwner(projectPath: string): string {
  const folder = path.resolve(projectPath)
  return OWNER + (process.platform === 'win32' ? folder[0]!.toUpperCase() + folder.slice(1) : folder)
}

export function projectOfOwner(owner: string): string | null {
  return owner.startsWith(OWNER) ? owner.slice(OWNER.length) : null
}

async function settings(projectPath: string, file: string): Promise<Record<string, unknown>> {
  const dir = projectClaudeDir(projectPath)
  if (!dir) return {}
  try {
    const text = await fs.readFile(path.join(dir, file), 'utf-8')
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {} // absent or unreadable: nothing of it can run
  }
}

/** One text per declaration, however its file orders the fields: rewriting the
 *  file without a change does not ask again. */
export function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered)
  if (!value || typeof value !== 'object') return value
  const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
  return Object.fromEntries(fields.map(([name, field]) => [name, ordered(field)]))
}

/** Every hook the project declares; none while either file turns them off. */
export async function readProjectHooks(projectPath: string): Promise<HookSettings> {
  const files = await Promise.all(FILES.map(file => settings(projectPath, file)))
  if (files.some(file => file.disableAllHooks === true)) return {}
  const out: HookSettings = {}
  for (const { hooks } of files) {
    if (!hooks || typeof hooks !== 'object') continue
    for (const [event, matchers] of Object.entries(hooks)) {
      if (!Array.isArray(matchers)) continue
      const usable = matchers.filter(matcher => Array.isArray(matcher?.hooks)) // written by hand
      if (usable.length) (out[event] ??= []).push(...(ordered(usable) as typeof usable))
    }
  }
  return out
}

export async function approvedProjectHooks(projectPath: string): Promise<HookSettings> {
  return filterApprovedHooks(projectHookOwner(projectPath), await readProjectHooks(projectPath))
}

/** Projects whose chats were opened since this host started, by owner name. */
export const openedProjects = new Set<string>()
let opened: ((owner: string) => void) | undefined

/** Told of every opened project that declares hooks. */
export function watchOpenedProjects(listener: (owner: string) => void): void {
  opened = listener
}

/** `{hooks}` that the person allowed, as published; undefined: none. */
export async function publishedProjectHooks(projectPath: string): Promise<string | undefined> {
  if (Object.keys(await readProjectHooks(projectPath)).length) {
    const owner = projectHookOwner(projectPath)
    openedProjects.add(owner)
    opened?.(owner)
  }
  const hooks = await approvedProjectHooks(projectPath)
  return Object.keys(hooks).length ? JSON.stringify({ hooks }) : undefined
}

/** Project settings as the server gets them: allowed hooks go apart from them. */
export function withoutHooks(text: string | undefined): string | undefined {
  try {
    const { hooks, ...rest } = JSON.parse(text!.replace(/^\uFEFF/, ''))
    return hooks === undefined ? text : JSON.stringify(rest)
  } catch {
    return text
  }
}
