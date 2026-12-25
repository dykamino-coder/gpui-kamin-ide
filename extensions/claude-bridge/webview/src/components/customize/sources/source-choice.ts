// What a person may choose of a source, and what comes along with it.
import type { SourceInfo, SourceItem, SourceItemKind } from '@kamin/bridge-contracts/extension-source'

export const GROUPS: Array<{ kind: SourceItemKind; title: string; icon: string }> = [
  { kind: 'plugin', title: 'Plugins', icon: 'fa-puzzle-piece' },
  { kind: 'marketplace', title: 'Marketplaces', icon: 'fa-store' },
  { kind: 'hook', title: 'Hooks', icon: 'fa-link' },
  { kind: 'skill', title: 'Skills', icon: 'fa-wand-magic-sparkles' },
  { kind: 'command', title: 'Commands', icon: 'fa-terminal' },
  { kind: 'agent', title: 'Agents', icon: 'fa-users' },
  { kind: 'rule', title: 'Rules', icon: 'fa-list-check' },
  { kind: 'connector', title: 'MCP servers', icon: 'fa-plug' },
  { kind: 'sign-in', title: 'Sign-ins', icon: 'fa-key' },
  { kind: 'instructions', title: 'Instructions', icon: 'fa-file-lines' },
  { kind: 'setting', title: 'Settings', icon: 'fa-gear' },
]

export type SourceFilter = 'all' | 'new' | 'changed'

const FILTERS: Record<SourceFilter, readonly SourceItem['state'][] | null> = {
  all: null, new: ['new'], changed: ['changed', 'both', 'kept'],
}

export const inFilter = (item: SourceItem, filter: SourceFilter): boolean =>
  !!item.error || (FILTERS[filter]?.includes(item.state) ?? true)

export function found(item: SourceItem, query: string): boolean {
  const text = `${item.name} ${item.description ?? ''}`.toLowerCase()
  return query.toLowerCase().split(/\s+/).every(word => text.includes(word))
}

export const canBring = ({ state }: SourceItem): boolean => state !== 'same' && state !== 'gone'

/** Replaces nothing of the person's own: may be chosen many at once. */
export const replacesNothing = ({ state }: SourceItem): boolean => state === 'new' || state === 'changed'

/** Turned on there, so what Bridge used while it still read that folder. */
export const wasInUse = ({ state, off }: SourceItem): boolean => state === 'new' && !off

/** What Bridge has nothing of comes along with a thing that does not work
 *  without it: its key and the names of those that need it. */
export function neededBy(items: SourceItem[], chosen: ReadonlySet<string>): Map<string, string[]> {
  const byKey = new Map(items.map(item => [item.key, item]))
  const needed = new Map<string, string[]>()
  const open = items.filter(({ key }) => chosen.has(key))
  for (const item of open) {
    for (const key of item.needs ?? []) {
      const other = byKey.get(key)
      if (!other || (other.state !== 'new' && other.state !== 'removed')) continue
      const names = needed.get(key)
      if (names) names.push(item.name)
      else {
        needed.set(key, [item.name])
        if (!chosen.has(key)) open.push(other)
      }
    }
  }
  return needed
}

/** Hooks, also those inside plugins, that run nowhere until they are brought. */
export function idleHooks(items: SourceItem[]): string[] {
  return items.filter(wasInUse).flatMap(({ kind, name, description, hooks }) =>
    kind === 'hook' ? [description ? `${name}: ${description}` : name] : hooks ? [`plugin ${name}: ${hooks.join(', ')}`] : [])
}

const STATES: Record<SourceItem['state'], string> = {
  new: 'New', changed: 'Changed', both: 'Different', kept: 'Yours', removed: 'Removed', same: 'In Bridge', gone: 'Not found',
}
export const stateName = ({ state }: SourceItem): string => STATES[state]

/** What the person should know before choosing it. */
export function notesOf(item: SourceItem, needs: string[] | undefined, from: SourceInfo): string[] {
  const { state, change, off, leadsBack, signInAgain, notes } = item
  if (state === 'same') return []
  return [
    ...(change ? [change] : []),
    ...(state === 'both' ? ['Different here and there: bringing it replaces what Bridge has'] : []),
    ...(state === 'kept' ? ['You changed it in Bridge: bringing it replaces your version'] : []),
    ...(state === 'removed' ? ['You removed it from Bridge'] : []),
    ...(needs ? [`Comes along: needed by ${needs.join(', ')}`] : []),
    ...(off ? [`Turned off in ${from.name}`] : []),
    ...(signInAgain ? ['You will have to sign in again'] : []),
    ...(notes ?? []),
    ...(leadsBack ? [`Will still use files in ${from.folder}`] : []),
  ]
}

export const count = (number: number, one: string, many = one + 's'): string => `${number} ${number === 1 ? one : many}`
