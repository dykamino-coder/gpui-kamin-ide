// Bringing what a person chose from another program into Bridge's folder. This
// module alone opens the folders of other programs, and only when it is asked.
import fs from 'node:fs'
import type { SourceId, SourceInfo, SourceItem, SourceItemKind, SourceItemState, SourceList, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import { claudeHome, codexHome } from '../bridge-home'
import { antigravityFolders, findInAntigravity, hasAntigravity } from './antigravity'
import { claudeFolders, findInClaude } from './claude'
import { codexFolders, findInCodex } from './codex'
import { explain, inWords } from './failure'
import { ChangedCopy, type Context, type Found } from './found'
import { changeLedger, fingerprinter, readLedger, type Ledger, type Taken } from './ledger'
import { withSourcesLock } from './lock'
import { sourcePaths, type SourceFolder } from './moved-paths'
import { clearIncoming } from './tree'

interface Source extends Omit<SourceInfo, 'id'> {
  /** Bridge worked with its things before it had a folder of its own. */
  used?: true

  isHere(): boolean
  folders(): SourceFolder[]
  find(context: Context): Promise<{ found: Found[]; unreadable: SourceList['unreadable']; stays?: string[] }>
}

const SOURCES: Record<SourceId, Source> = {
  claude: { name: 'Claude Code', folder: '~/.claude', used: true, isHere: () => fs.existsSync(claudeHome().root), folders: claudeFolders, find: findInClaude },
  codex: {
    // In the image of Bridge this folder is its own, with the account of the server in it.
    name: 'Codex', folder: '~/.codex', isHere: () => process.env.BRIDGE_CONTAINER !== '1' && fs.existsSync(codexHome().root),
    folders: codexFolders, find: findInCodex,
  },
  antigravity: {
    name: 'Antigravity', folder: '~/.gemini', isHere: () => process.env.BRIDGE_CONTAINER !== '1' && hasAntigravity(),
    folders: antigravityFolders, find: findInAntigravity,
  },
}

export const usedBefore = (source: SourceId): boolean => SOURCES[source].used === true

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
  const context: Context = { mark: await fingerprinter(keep), taken: ledger.taken, paths: sourcePaths(folders()) }
  const { found, ...rest } = await find(context)
  const byKey = new Map(found.map(item => [keyOf(item.kind, item.id), item]))
  const version = (item: Found) => {
    const { take: _take, ...facts } = item
    return context.mark([source, facts, takenOf(item, ledger)])
  }
  const revisions = Object.fromEntries([...byKey].map(([key, item]) => {
    const paths = item.needs?.map(need => byKey.get(need)).map(other => other && version(other))
    return [key, context.mark([version(item), paths])]
  }))
  return { revisions, found: found.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)), ...rest }
}

const takenOf = ({ kind, id, was }: Found, { taken }: Ledger): Taken | undefined => taken[keyOf(kind, was ?? id)]

function shown(found: Found, ledger: Ledger): SourceItem {
  const { id, kind, proof: _proof, theirs: _theirs, ours: _ours, was: _was, take: _take, needs, notes, ...rest } = found
  const key = keyOf(kind, id)
  const { error, detail, partial } = ledger.failed[key] ?? {}
  return {
    ...rest, kind, key, state: stateOf(found, takenOf(found, ledger)),
    ...(needs?.length ? { needs } : {}), ...(notes?.length ? { notes } : {}), ...(error ? { error } : {}), ...(partial ? { partial } : {}), ...(detail ? { detail } : {}),
  }
}

export async function listSource(source: SourceId): Promise<SourceList> {
  const ledger = readLedger(source)
  const { revisions, found, unreadable, stays } = await look(source, ledger, false)
  const items = found.map((item) => shown(item, ledger))
  const listed = new Set(items.map(({ key }) => key))
  const gone = Object.entries(ledger.failed).filter(([key]) => !listed.has(key)).map(([key, failure]): SourceItem =>
    ({ key, kind: key.slice(0, key.indexOf('/')) as SourceItemKind, state: 'gone', ...failure }))
  return { source, revisions, items: [...items, ...gone], unreadable, ...(stays?.length ? { stays } : {}) }
}

/** A large thing takes minutes: how much of it is there is told as often as an eye can follow. */
const STEP_MS = 250

/** Brings the chosen things, each on its own: one that fails does not stop the others. */
export function takeFromSource(source: SourceId, keys: readonly string[], progress: (at: SourceProgress) => void = () => {},
  seen?: Record<string, string>): Promise<SourceTransfer> {
  return withSourcesLock(async () => {
    const warnings = new Set<string>()
    await clearIncoming(note => warnings.add(note))
    const chosen = new Set(keys)
    const ledger = readLedger(source)
    const { found, revisions } = await look(source, ledger, true)
    const byKey = new Map(found.map(item => [keyOf(item.kind, item.id), item]))
    const items = found.filter(({ kind, id }) => chosen.has(keyOf(kind, id)))
    const result: SourceTransfer = { brought: [], failed: [] }
    // A write to the ledger cannot undo a copy that already succeeded.
    const record = async (change: (ledger: Ledger) => void) => {
      try { await changeLedger(source, change) } catch (error) {
        warnings.add('KBridge could not save the import history. ' + inWords(error).message)
      }
    }
    for (const [done, item] of items.entries()) {
      const key = keyOf(item.kind, item.id)
      chosen.delete(key)
      const at = { source, done, total: items.length, name: item.name }
      progress(at)
      let told = Date.now()
      const step = (part: number) => {
        if (Date.now() - told < STEP_MS) return
        told = Date.now()
        progress({ ...at, part })
      }
      // A confirmation is for these exact bytes on both sides, not for a name.
      const dependency = item.kind === 'hook' || item.kind === 'connector' || item.kind === 'setting'
        ? item.needs?.find(need => {
          const other = byKey.get(need)
          return !result.brought.includes(need) && (!other || other.ours !== other.theirs)
        }) : undefined
      if (!seen?.[key] || seen[key] !== revisions[key] || dependency) {
        ;(result.review ??= []).push(key)
        const error = dependency ? `Review and bring ${dependency} first. Its local copy is different or missing.`
          : 'The source or local copy changed. Review it and select it again.'
        result.failed.push({ key, name: item.name, error })
        continue
      }
      const kept = new Set<string>()
      try {
        // Another window may have brought it while this one waited.
        const ours = stateOf(item, takenOf(item, ledger)) === 'same' ? item.ours!
          : await item.take({ step, kept, warn: note => warnings.add(item.name + ': ' + note) })
        await record(({ taken, failed }) => {
          if (item.was) delete taken[keyOf(item.kind, item.was)]
          taken[key] = { theirs: item.theirs, ours }
          delete failed[key]
        })
        result.brought.push(key)
      } catch (error) {
        if (kept.size || error instanceof ChangedCopy) (result.review ??= []).push(key)
        const reason = explain(error)
        const failure = { name: item.name, ...reason, ...(kept.size && {
          partial: true as const, error: [...kept, reason.error].join(' '),
        }) }
        result.failed.push({ key, ...failure })
        await record(({ failed }) => { failed[key] = failure })
      }
    }
    for (const key of chosen) {
      result.failed.push({ key, name: key.slice(key.indexOf('/') + 1), error: 'It is no longer there.' })
      await record(({ failed }) => { delete failed[key] })
    }
    await record(kept => { Object.assign(kept, { offered: true, left: 0 }) })
    if (warnings.size) result.warning = [...warnings].join(' ')
    progress({ source, done: items.length, total: items.length, name: '' })
    return result
  })
}
