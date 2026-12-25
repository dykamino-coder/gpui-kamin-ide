// The person's own hooks, in the settings of Bridge.
import { bridgeHome } from '../bridge-home'
import { readJsonObject } from '../json-settings'
import { readOwn, writeOwn } from '../own-files'
import { readLedger } from '../sources/ledger'

export interface HookGroup<H = Record<string, unknown>> { matcher?: string; hooks: H[] }
export type HookGroups<H = Record<string, unknown>> = Record<string, HookGroup<H>[]>

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** `broken`: the file could not be read, so what its hooks protect is unknown. */
export function userHooks(): { hooks: Record<string, unknown>; settings: Record<string, unknown>; broken: boolean } {
  try {
    const settings = readJsonObject(bridgeHome().settings)
    if (settings.hooks === undefined || isObject(settings.hooks)) return { hooks: settings.hooks ?? {}, settings, broken: false }
  } catch { /* named below */ }
  console.warn(`[hooks] ${bridgeHome().settings} could not be read`)
  return { hooks: {}, settings: {}, broken: true }
}

/** What the server gets of the settings. A hook that is not here may be one that
 *  protects something: for each such reason the server refuses the tools and
 *  shows it, instead of letting them run without the hook. */
export function userSettingsText(): string | undefined {
  const { hooks, settings: { disableAllHooks, statusLine }, broken } = userHooks()
  const missing = [
    ...(broken ? [`Unreadable hook settings: ${bridgeHome().settings}`] : []),
    ...Object.entries(readLedger('claude').failed).filter(([key]) => key.startsWith('hook/'))
      .map(([, { name, error }]) => `The hook ${name} you chose is not in Bridge: ${error.replace(/\.$/, '')}. Bring it again or give it up in Customize → Sources.`),
  ]
  const sent = { ...hooks }
  if (missing.length) {
    const own = sent.PreToolUse
    sent.PreToolUse = [...(Array.isArray(own) ? own : own === undefined ? [] : [own]),
      ...missing.map((description) => ({ hooks: [{ type: 'command', command: '', description }] }))]
  }
  const settings = {
    ...(disableAllHooks === true ? { disableAllHooks } : {}), ...(statusLine === undefined ? {} : { statusLine }),
    ...(Object.keys(sent).length ? { hooks: sent } : {}),
  }
  return Object.keys(settings).length ? JSON.stringify(settings) : undefined
}

export function changeUserHooks<H = Record<string, unknown>>(change: (hooks: HookGroups<H>) => void): void {
  // Also for hooks of an unknown form, which a change would lose.
  if (userHooks().broken) throw new Error('settings.json could not be read')
  const settings = readOwn('settings')
  settings.hooks ??= {}
  change(settings.hooks as HookGroups<H>)
  writeOwn('settings', settings)
}
