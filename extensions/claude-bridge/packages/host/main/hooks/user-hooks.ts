// The person's own hooks: those written in Bridge and those of Claude Code,
// whose settings are only read. One of Claude Code can be turned off here, or
// copied; the copy is edited and the original stays off.
import { createHash } from 'node:crypto'
import type { ExtensionSource } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome, claudeHome } from '../bridge-home'
import { readJsonObject } from '../json-settings'
import { readOwn, writeOwn } from '../own-files'
import { ordered } from '../sync/project-hooks'

export interface HookGroup<H = Record<string, unknown>> { matcher?: string; hooks: H[] }
export type HookGroups<H = Record<string, unknown>> = Record<string, HookGroup<H>[]>

export interface UserHook {
  /** The same as long as the hook is not changed. */
  id: string
  event: string
  matcherIdx: number
  matcher?: string
  handler: Record<string, unknown>
  from: ExtensionSource
  enabled: boolean
}

const isObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)

const hookId = (event: string, matcher: string | undefined, handler: unknown): string =>
  createHash('sha256').update(JSON.stringify(ordered({ event, matcher, handler }))).digest('hex').slice(0, 16)

function load(file: string): { settings: Record<string, any>; hooks: Record<string, unknown>; broken: boolean } {
  try {
    const settings = readJsonObject(file)
    if (settings.hooks === undefined || isObject(settings.hooks)) return { settings, hooks: settings.hooks ?? {}, broken: false }
  } catch { /* named below */ }
  console.warn(`[hooks] ${file} could not be read`)
  return { settings: {}, hooks: {}, broken: true }
}

function list(hooks: Record<string, unknown>, from: ExtensionSource): UserHook[] {
  return Object.entries(hooks).flatMap(([event, groups]) => !Array.isArray(groups) ? [] : groups.flatMap((group, matcherIdx) =>
    !Array.isArray(group?.hooks) ? [] : (group.hooks as Record<string, unknown>[]).map((handler) => (
      { id: hookId(event, group.matcher, handler), event, matcherIdx, matcher: group.matcher, handler, from, enabled: true }))))
}

/** Every hook; one that is in both files is shown once, as Bridge's. */
export function listUserHooks(): UserHook[] {
  const { settings, hooks } = load(bridgeHome().settings)
  const own = list(hooks, 'bridge')
  const known = new Set(own.map(({ id }) => id))
  const off = new Set<string>(settings.disabledHooks)
  return [...own, ...list(load(claudeHome().settings).hooks, 'claude').filter(({ id }) => !known.has(id))
    .map((hook) => ({ ...hook, enabled: !off.has(hook.id) }))]
}

/** What runs, and the files that could not be read: what they protect is unknown. */
export function activeUserHooks(): { hooks: Record<string, unknown[]>; disabled: boolean; broken: string[] } {
  const own = load(bridgeHome().settings)
  const claude = load(claudeHome().settings)
  const skip = new Set<string>([...own.settings.disabledHooks ?? [], ...list(own.hooks, 'bridge').map(({ id }) => id)])
  const hooks: Record<string, unknown[]> = {}
  // A declaration in the wrong form goes on as it is: the server refuses the
  // tools it may protect, and dropping it here would allow them.
  const add = (event: string, groups: unknown) => { (hooks[event] ??= []).push(...(Array.isArray(groups) ? groups : [groups])) }
  for (const [event, groups] of Object.entries(own.hooks)) add(event, groups)
  for (const [event, groups] of Object.entries(claude.hooks)) {
    add(event, !Array.isArray(groups) ? groups : groups.flatMap((group) => {
      if (!Array.isArray(group?.hooks)) return [group]
      const left = group.hooks.filter((handler: unknown) => !skip.has(hookId(event, group.matcher, handler)))
      return left.length ? [{ ...group, hooks: left }] : []
    }))
  }
  return {
    hooks: Object.fromEntries(Object.entries(hooks).filter(([, groups]) => groups.length)),
    disabled: (own.settings.disableAllHooks ?? claude.settings.disableAllHooks) === true,
    broken: [...(own.broken ? ['~/.kbridge/settings.json'] : []), ...(claude.broken ? ['~/.claude/settings.json'] : [])],
  }
}

/** The settings the server gets: those of Claude Code with the hooks that run. */
export function userSettingsText(): string | undefined {
  const { hooks, disabled, broken } = activeUserHooks()
  for (const file of broken) {
    (hooks.PreToolUse ??= []).push({ hooks: [{ type: 'command', command: '', description: `Unreadable hook settings: ${file}` }] })
  }
  const { hooks: _, disableAllHooks: __, ...rest } = load(claudeHome().settings).settings
  const settings = { ...rest, ...(disabled ? { disableAllHooks: true } : {}), ...(Object.keys(hooks).length ? { hooks } : {}) }
  return Object.keys(settings).length ? JSON.stringify(settings) : undefined
}

export function changeOwnHooks<H = Record<string, unknown>>(change: (hooks: HookGroups<H>, settings: Record<string, any>) => void): void {
  const settings = readOwn('settings')
  settings.hooks ??= {}
  if (!isObject(settings.hooks)) throw new Error('Expected a hooks object in settings.json')
  change(settings.hooks as HookGroups<H>, settings)
  writeOwn('settings', settings)
}

function claudeHook(id: string): UserHook {
  const hook = listUserHooks().find((row) => row.id === id && row.from === 'claude')
  if (!hook) throw new Error('Hook not found or changed. Refresh the list.')
  return hook
}

/** Turns a hook of Claude Code on or off in Bridge. */
export function setHookEnabled(id: string, enabled: boolean): void {
  if (!enabled) claudeHook(id)
  changeOwnHooks((_hooks, settings) => {
    const off = new Set<string>(settings.disabledHooks)
    if (enabled) off.delete(id)
    else off.add(id)
    settings.disabledHooks = [...off]
  })
}

/** Makes Bridge's own copy of a hook of Claude Code, to edit it. */
export function copyHook(id: string): void {
  const { event, matcher, handler } = claudeHook(id)
  changeOwnHooks((hooks, settings) => {
    (hooks[event] ??= []).push({ matcher, hooks: [handler] })
    settings.disabledHooks = [...new Set([...settings.disabledHooks ?? [], id])]
  })
}
