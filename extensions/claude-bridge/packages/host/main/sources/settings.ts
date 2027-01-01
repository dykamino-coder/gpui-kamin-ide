// What Bridge uses of the settings of a source, in the form of Claude Code: hooks, the
// status line, the tools and files denied to the agent, and the switch that turns all hooks off.
import { isDeepStrictEqual } from 'node:util'
import { hookSupportRow, isHookEvent } from '@kamin/bridge-contracts/hook-events'
import { bridgeHome } from '../bridge-home'
import { changeOwn, readOwn } from '../own-files'
import { assertCopy, ChangedCopy, field, objectOf, put, type Context, type Found, type Json } from './found'
import { isRecord } from '@kamin/bridge-contracts/is-record'

interface OneHook { event: string; matcher?: string; handler: Json }

export function* hooksOf(hooks: unknown): Generator<OneHook> {
  for (const [event, groups] of Object.entries(objectOf(hooks))) {
    if (!Array.isArray(groups)) continue
    for (const group of groups) {
      for (const handler of Array.isArray(group?.hooks) ? group.hooks : [])
        if (isRecord(handler)) yield { event, matcher: typeof group.matcher === 'string' ? group.matcher : undefined, handler }
    }
  }
}

/** Replace only the exact declaration the person saw in this group. */
async function addHook({ event, matcher, handler }: OneHook, replaced?: Json) {
  await changeOwn('settings', (settings) => {
    const hooks = settings.hooks ??= {}
    if (!isRecord(hooks)) throw new Error('Expected a hooks object in settings.json')
    const groups = field(hooks, event) ?? []
    if (!Array.isArray(groups)) throw new Error(`Expected a list of ${event} hooks in settings.json`)
    for (const group of groups) {
      const at = Array.isArray(group?.hooks) ? group.hooks.findIndex((one: unknown) => isDeepStrictEqual(one, replaced)) : -1
      if (replaced && at >= 0 && group.matcher === matcher) {
        group.hooks[at] = handler
        return
      }
    }
    if (replaced) throw new ChangedCopy()
    if ([...hooksOf(hooks)].some(one => one.event === event && one.matcher === matcher && isDeepStrictEqual(one.handler, handler))) {
      throw new ChangedCopy()
    }
    const last = groups.at(-1)
    if (last && last.matcher === matcher && Array.isArray(last.hooks)) last.hooks.push(handler)
    else groups.push({ ...(matcher === undefined ? {} : { matcher }), hooks: [handler] })
    put(hooks, event, groups)
  })
}

export const whatRuns = (handler: Json): string =>
  [handler.command ?? handler.url ?? handler.prompt ?? handler.tool, ...(Array.isArray(handler.args) ? handler.args : [])].filter(Boolean).join(' ')

/** What only the source knows of a hook. */
export interface AboutHook { off?: boolean; notes?: string[] }

const notRunIn = (event: string): string[] => {
  const all = isHookEvent(event) ? hookSupportRow(event) : []
  const without = all.filter(({ mode }) => mode === 'unavailable').map(({ engine }) => engine)
  if (without.length === all.length) return ['No engine in KBridge runs it']
  return without.length ? [`${without.join(' and ')} ${without.length === 1 ? 'does' : 'do'} not run it`] : []
}

/** `about`: by handler. */
export function findHooks({ mark, taken, paths }: Context, theirs: Json, about?: ReadonlyMap<unknown, AboutHook>): Found[] {
  const markOf = ({ event, matcher, handler }: OneHook) => mark([event, matcher, handler])
  const own = new Map([...hooksOf(readOwn('settings').hooks)].map((hook) => [markOf(hook), hook]))
  const there = new Map([...hooksOf(theirs.hooks)].map((hook) => [markOf(hook), hook]))
  // A hook has no name, so a changed one looks like another. It is the changed
  // one when a brought hook for the same event and tools is there no longer.
  const gone = Object.entries(taken).flatMap(([key, { theirs: id, ours }]) =>
    key === `hook/${id}` && !there.has(id) && own.has(ours) ? [{ id, ours, hook: own.get(ours)! }] : [])
  const found = new Map<string, Found>()
  for (const [id, hook] of there) {
    const kept = taken[`hook/${id}`]
    const at = kept || own.has(id) ? -1 : gone.findIndex((one) => one.hook.event === hook.event && one.hook.matcher === hook.matcher)
    const before = at < 0 ? undefined : gone.splice(at, 1)[0]
    const target = paths.planned(hook.handler)
    found.set(id, {
      kind: 'hook', id, theirs: id,
      name: hook.matcher ? `${hook.event} · ${hook.matcher}` : hook.event,
      description: whatRuns(target),
      ...paths.ledInto(hook.handler),
      off: theirs.disableAllHooks === true || about?.get(hook.handler)?.off || undefined,
      notes: [...notRunIn(hook.event), ...(about?.get(hook.handler)?.notes ?? [])],
      ours: own.has(id) ? id : kept && own.has(kept.ours) ? kept.ours : before?.ours,
      was: before?.id,
      async take() {
        assertCopy(mark, target, paths.moved(hook.handler))
        const moved = { ...hook, handler: target }
        await addHook(moved, before?.hook.handler)
        return markOf(moved)
      },
    })
  }
  return [...found.values()]
}

/** `/path` in a rule for files starts at the folder of its settings file, which is another one now. */
const movedRule = (rule: string): string => rule.replace(/^((?:Read|Grep|Glob|Edit|Write|NotebookEdit|MultiEdit)\(!?)\/(?!\/)/, '$1~/.claude/')

function findDenied({ mark }: Context, theirs: Json): Found[] {
  const listOf = (settings: Json): string[] => {
    const deny = objectOf(settings.permissions).deny
    return Array.isArray(deny) ? deny.filter((rule): rule is string => typeof rule === 'string' && !!rule.trim()) : []
  }
  const rules = listOf(theirs)
  if (!rules.length) return []
  const own = listOf(readOwn('settings'))
  const whole = mark(rules)
  const missing = (have: string[]) => rules.map(movedRule).filter((rule) => !have.includes(rule))
  return [{
    kind: 'setting', id: 'permissions.deny', name: 'Denied tools and files', description: rules.join(', '), theirs: whole,
    ours: missing(own).length ? (own.length ? mark(own) : undefined) : whole,
    async take() {
      // Bridge's own rules stay: dropping one would allow what it denies.
      await changeOwn('settings', (settings) => {
        const have = listOf(settings)
        settings.permissions = { ...objectOf(settings.permissions), deny: [...have, ...missing(have)] }
      })
      return whole
    },
  }]
}

function findValue({ mark, paths }: Context, theirs: Json, id: string, name: string, description: string, notes: string[] = []): Found[] {
  const value = theirs[id]
  if (value === undefined || value === false) return []
  const own = readOwn('settings')[id]
  const target = paths.planned(value)
  if (id === 'statusLine') description = whatRuns(objectOf(target))
  return [{
    kind: 'setting', id, name, description, notes, ...paths.ledInto(value), theirs: mark(value), ours: own === undefined ? undefined : mark(own),
    async take() {
      const moved = paths.moved(value)
      assertCopy(mark, target, moved)
      await changeOwn('settings', (settings) => { assertCopy(mark, own, settings[id]); settings[id] = moved })
      return mark(moved)
    },
  }]
}

export const findSettings = (context: Context, theirs: Json): Found[] => [
  ...findHooks(context, theirs),
  ...findDenied(context, theirs),
  ...findValue(context, theirs, 'statusLine', 'Status line', whatRuns(objectOf(theirs.statusLine)), ['Only Claude shows it']),
  ...findValue(context, theirs, 'disableAllHooks', 'All hooks turned off', `No hook runs while this is in ${bridgeHome().settings}`),
]
