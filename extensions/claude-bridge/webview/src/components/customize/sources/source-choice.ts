// What a person may choose of a source, and what comes along with it.
import { eventHint, hookCondition } from '../hooks/hook-condition'
import { formatReviewText } from '../hooks/hook-approval-display'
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
export const FILTER_NAMES: Record<SourceFilter, string> = { all: 'All', new: 'New', changed: 'Changed' }

const FILTERS: Record<SourceFilter, readonly SourceItem['state'][] | null> = {
  all: null, new: ['new'], changed: ['changed', 'both', 'kept'],
}

export const inFilter = (item: SourceItem, filter: SourceFilter): boolean =>
  !!item.error || (FILTERS[filter]?.includes(item.state) ?? true)

// Source hook names carry the event and an optional matcher. Plugin summaries
// have only event names, so a tool-specific condition would be misleading.
export function sourceName({ kind, name }: SourceItem): string {
  if (kind !== 'hook') return name
  const [event, ...matcher] = name.split(' · ')
  return hookCondition(event!, formatReviewText(matcher.join(' · ')))
}

export function found(item: SourceItem, query: string): boolean {
  const text = `${item.name} ${item.kind === 'hook' ? sourceName(item) : ''} ${item.description ?? ''}`.toLowerCase()
  return query.toLowerCase().split(/\s+/).every(word => text.includes(word))
}

// Older hosts may return a version match alongside a partial registration.
const reviewSetup = (item: SourceItem) => item.settingsOnly || (item.kind === 'plugin' && item.partial && item.state === 'same')

export const canBring = (item: SourceItem): boolean => item.state !== 'gone' && (item.state !== 'same' || !!reviewSetup(item))

/** Replaces nothing of the person's own: may be chosen many at once. */
export const needsChoice = (item: SourceItem): boolean =>
  !!item.partial || !!item.settingsOnly || runsByItself(item) || item.kind === 'connector' || item.kind === 'setting' || item.kind === 'sign-in'

export const replacesNothing = (item: SourceItem): boolean =>
  !needsChoice(item) && (item.state === 'new' || item.state === 'changed')

/** How many things Bridge has nothing of. */
export const countNew = (items: readonly SourceItem[]): number => items.filter(({ state }) => state === 'new').length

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
      if (!other || needsChoice(other) || (other.state !== 'new' && other.state !== 'removed')) continue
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

/** A hook, or a plugin that has some: its commands start without being asked for. */
export const runsByItself = ({ kind, hooks }: SourceItem): boolean => kind === 'hook' || !!hooks?.length

/** The kinds a person knows by name; the others stand together in one line. */
const NAMED: readonly SourceItemKind[] = ['plugin', 'hook', 'skill', 'connector', 'setting', 'sign-in']

export interface SummaryLine { title: string; icon: string; about: string; items: SourceItem[] }

/** What there is, in a few lines. */
export function summaryOf(items: SourceItem[], reviewing = true): SummaryLine[] {
  const groups = GROUPS.map(group => ({ ...group, items: items.filter(({ kind }) => kind === group.kind) })).filter(group => group.items.length > 0)
  const named = groups.filter(({ kind }) => NAMED.includes(kind))
  const others = groups.filter(({ kind }) => !NAMED.includes(kind))
  const names = (rows: SourceItem[]) => rows.some(needsChoice)
    ? rows.map(item => [sourceName(item), item.description, ...item.notes ?? []].filter((value): value is string => !!value).map(formatReviewText).join(' · ')).join('\n')
    : rows.slice(0, 3).map(sourceName).join(', ')
    + (rows.length > 3 ? ` and ${rows.length - 3} more` : '')
  const line = ({ kind, title, icon, items: own }: (typeof groups)[number]): SummaryLine => ({
    title, icon, items: own,
    about: kind === 'hook'
      ? reviewing ? `Only bring hooks you trust.\n${names(own)}` : names(own)
      : reviewing && own.some(runsByItself) && !items.some(item => item.kind === 'hook')
        ? `${names(own)}. Only bring plugins you trust. They can run commands automatically.` : names(own),
  })
  if (others.length < 2) return [...named, ...others].map(line)
  return [...named.map(line), {
    title: 'And more', icon: 'fa-layer-group', items: others.flatMap(({ items: own }) => own),
    about: others.map(({ title }) => title).join(', '),
  }]
}

/** Said of a thing only when it sets it apart: most of a first list is new. */
const STATES: Partial<Record<SourceItem['state'], string>> = {
  changed: 'Changed', both: 'Different', kept: 'Yours', removed: 'Removed', same: 'In KBridge', gone: 'Not found',
}
export const stateName = (item: SourceItem): string | undefined => reviewSetup(item) ? 'Review setup' : STATES[item.state]

/** The parts a list falls into; none while it is all of one part. */
export function filtersOf(items: SourceItem[]): SourceFilter[] {
  const parts = (['new', 'changed'] as const).filter(part => items.some(({ state }) => FILTERS[part]!.includes(state)))
  return parts.length === 0 || items.every(({ state }) => FILTERS[parts[0]!]!.includes(state)) ? [] : ['all', ...parts]
}

/** What the person should know before choosing it. */
export function notesOf(item: SourceItem, needs: string[] | undefined, from: SourceInfo): string[] {
  const { state, change, off, leadsBack, signInAgain, notes, hooks } = item
  if (state === 'same') return []
  return [
    ...(change ? [change] : []),
    ...(item.settingsOnly ? ['Bring missing settings only. Your files and existing choices stay as they are.'] : []),
    ...(!item.settingsOnly && state === 'both' ? ['Different here and there: bringing it replaces what KBridge has'] : []),
    ...(!item.settingsOnly && state === 'kept' ? ['You changed it in KBridge: bringing it replaces your version'] : []),
    ...(state === 'removed' ? ['You removed it from KBridge'] : []),
    ...(needs ? [`Comes along: needed by ${needs.join(', ')}`] : []),
    ...(hooks?.length ? [`Runs commands automatically ${hooks.map(event => eventHint(event) || `on ${formatReviewText(event)}`).join(', ')}`] : []),
    ...(off ? [`Turned off in ${from.name}`] : []),
    ...(signInAgain ? ['You will have to sign in again'] : []),
    ...(notes ?? []),
    ...(leadsBack ? [`Will still use files in ${from.folder}`] : []),
  ]
}

export const count = (number: number, one: string, many = one + 's'): string => `${number} ${number === 1 ? one : many}`
