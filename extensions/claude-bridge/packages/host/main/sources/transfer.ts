// Bringing what a person chose from another program into Bridge's folder. This
// module alone opens the folders of other programs, and only when it is asked.
import fs from 'node:fs'
import type { SourceId, SourceInfo, SourceItem, SourceItemKind, SourceItemState, SourceList, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import { claudeHome } from '../bridge-home'
import { claudeFolders, findInClaude } from './claude'
import { explain } from './failure'
import type { Context, Found } from './found'
import { changeLedger, fingerprinter, readLedger, type Ledger, type Taken } from './ledger'
import { withSourcesLock } from './lock'
import { sourcePaths, type SourceFolder } from './moved-paths'
import { clearIncoming } from './tree'

interface Source extends Omit<SourceInfo, 'id'> {
  isHere(): boolean
  folders(): SourceFolder[]
  find(context: Context): Promise<{ found: Found[]; unreadable: SourceList['unreadable'] }>
}

const SOURCES: Record<SourceId, Source> = {
  claude: { name: 'Claude Code', folder: '~/.claude', isHere: () => fs.existsSync(claudeHome().root), folders: claudeFolders, find: findInClaude },
}

export const foundSources = (): SourceInfo[] => Object.entries(SOURCES)
  .filter(([, source]) => source.isHere()).map(([id, { name, folder }]) => ({ id: id as SourceId, name, folder }))

/** What others lead into comes first: a hook may run a script of a skill. */
const ORDER: SourceItemKind[] = ['marketplace', 'plugin', 'skill', 'command', 'agent', 'rule', 'instructions', 'hook', 'connector', 'sign-in', 'setting']

export function stateOf({ theirs, ours }: Pick<Found, 'theirs' | 'ours'>, taken: Taken | undefined): SourceItemState {
  if (theirs === ours) return 'same'
  if (!taken) return ours === undefined ? 'new' : 'both'
  if (ours === undefined) return 'removed'
  const there = theirs !== taken.theirs
  if (ours === taken.ours) return there ? 'changed' : 'same'
  return there ? 'both' : 'kept'
}

const keyOf = (kind: SourceItemKind, id: string): string => `${kind}/${id}`

async function look(source: SourceId, ledger: Ledger, keep: boolean) {
  const { find, folders } = SOURCES[source]
  const context: Context = { mark: fingerprinter(keep), taken: ledger.taken, paths: sourcePaths(folders()) }
  const { found, unreadable } = await find(context)
  return { found: found.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)), unreadable }
}

const takenOf = ({ kind, id, was }: Found, { taken }: Ledger): Taken | undefined => taken[keyOf(kind, was ?? id)]

function shown(found: Found, ledger: Ledger): SourceItem {
  const { id, kind, theirs: _theirs, ours: _ours, was: _was, take: _take, needs, ...rest } = found
  const key = keyOf(kind, id)
  const { error, detail } = ledger.failed[key] ?? {}
  return {
    ...rest, kind, key, state: stateOf(found, takenOf(found, ledger)),
    ...(needs?.length ? { needs } : {}), ...(error ? { error } : {}), ...(detail ? { detail } : {}),
  }
}

export async function listSource(source: SourceId): Promise<SourceList> {
  const ledger = readLedger(source)
  const { found, unreadable } = await look(source, ledger, false)
  const items = found.map((item) => shown(item, ledger))
  const listed = new Set(items.map(({ key }) => key))
  const gone = Object.entries(ledger.failed).filter(([key]) => !listed.has(key)).map(([key, failure]): SourceItem =>
    ({ key, kind: key.slice(0, key.indexOf('/')) as SourceItemKind, state: 'gone', ...failure }))
  return { source, items: [...items, ...gone], unreadable }
}

/** Brings the chosen things, each on its own: one that fails does not stop the others. */
export function takeFromSource(source: SourceId, keys: readonly string[], progress: (at: SourceProgress) => void = () => {}): Promise<SourceTransfer> {
  return withSourcesLock(async () => {
    await clearIncoming()
    const chosen = new Set(keys)
    const ledger = readLedger(source)
    const { found } = await look(source, ledger, true)
    const items = found.filter(({ kind, id }) => chosen.has(keyOf(kind, id)))
    const result: SourceTransfer = { brought: [], failed: [] }
    for (const [done, item] of items.entries()) {
      const key = keyOf(item.kind, item.id)
      chosen.delete(key)
      progress({ source, done, total: items.length, name: item.name })
      try {
        // Another window may have brought it while this one waited.
        const ours = stateOf(item, takenOf(item, ledger)) === 'same' ? item.ours! : await item.take()
        changeLedger(source, ({ taken, failed }) => {
          if (item.was) delete taken[keyOf(item.kind, item.was)]
          taken[key] = { theirs: item.theirs, ours }
          delete failed[key]
        })
        result.brought.push(key)
      } catch (error) {
        const failure = { name: item.name, ...explain(error) }
        result.failed.push({ key, ...failure })
        changeLedger(source, ({ failed }) => { failed[key] = failure })
      }
    }
    for (const key of chosen) {
      result.failed.push({ key, name: key.slice(key.indexOf('/') + 1), error: 'It is no longer there.' })
      changeLedger(source, ({ failed }) => { delete failed[key] })
    }
    changeLedger(source, (kept) => { Object.assign(kept, { offered: true, left: 0 }) })
    progress({ source, done: items.length, total: items.length, name: '' })
    return result
  })
}
