// Files of the draft store that need care when it is read (draft-state.ts).
import fs from 'node:fs'
import path from 'node:path'
import { replaceState, syncDirectory } from './atomic-state.js'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const MAX_STORE = 32 * 1024 * 1024
export function isActive(draft: WorkspaceDraft): boolean {
  return !!draft.text || draft.attachments.length > 0
}

/** Charge the committed set, excluding both names replaced by a transfer.
 * Empty CAS records have a separate disk budget so clearing always frees a slot. */
export class DraftSizes extends Map<string, { bytes: number; physical: number }> {
  check(next?: { bytes: number; physical: number }, to?: string, from?: string): void {
    let count = 0, bytes = 0, physical = 0, cleared = 0
    function add(size: { bytes: number; physical: number }) {
      if (!size.bytes) { cleared += size.physical; return }
      count++
      bytes += size.bytes
      physical += size.physical
    }
    for (const [id, size] of this) if (id !== to && id !== from) add(size)
    if (next) add(next)
    if (count > 128) throw new Error('Too many workspace drafts')
    if (Math.max(bytes, physical, cleared) > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
  }
}

/** An interrupted transfer can leave both files on disk at full capacity.
 * Finish the recorded move before checking limits or exposing the store. */
export class DraftMoves {
  constructor(private readonly directory: string) {}

  begin(from: string, to: string, revision: number): void {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    replaceState(path.join(this.directory, from + '.move'), JSON.stringify({ to, revision }))
  }

  finish(from: string): void {
    fs.rmSync(path.join(this.directory, from + '.move'), { force: true })
    syncDirectory(this.directory)
  }

  recover(valid: (id: string) => boolean, revisionOf: (id: string) => number,
    move: (from: string, to: string) => void, drop: (id: string) => void): void {
    if (!fs.existsSync(this.directory)) return
    for (const name of fs.readdirSync(this.directory)) {
      if (!name.endsWith('.move')) continue
      const from = name.slice(0, -5)
      const { to, revision } = JSON.parse(fs.readFileSync(path.join(this.directory, name), 'utf8'))
      if (!valid(from) || typeof to !== 'string' || !valid(to) || to === from || !Number.isSafeInteger(revision) || revision < 1)
        throw new Error('Invalid draft transfer')
      if (revisionOf(to) >= revision) { drop(from); this.finish(from) }
      else if (revisionOf(from)) move(from, to)
      else throw new Error('Missing source of draft transfer')
    }
  }
}

const DAMAGED = '.damaged'
/** Another window of the same profile can be between its two writes. */
const UNUSED_FOR_MS = 24 * 60 * 60_000

/** One unreadable draft must not take the drafts of every other chat with it:
 *  its file is kept beside them under another name and reported. */
export function setAside(file: string, error: unknown): void {
  console.warn('[bridge] A saved draft could not be read; its file is kept as ' + path.basename(file) + DAMAGED,
    error instanceof Error ? error.message : error)
  try {
    fs.renameSync(file, file + DAMAGED)
  } catch {
    // It stays where it is and is reported again at the next start.
  }
}

/** Attachments no draft names any more. Kept while a set-aside draft may name them. */
export function removeUnusedManifests(manifests: string, drafts: string, used: ReadonlySet<string>, now = Date.now()): void {
  try {
    if (!fs.existsSync(manifests)) return
    if (fs.existsSync(drafts) && fs.readdirSync(drafts).some((name) => name.endsWith(DAMAGED))) return
    for (const name of fs.readdirSync(manifests)) {
      if (used.has(name.replace(/\.json$/, ''))) continue
      const file = path.join(manifests, name)
      if (now - fs.statSync(file).mtimeMs > UNUSED_FOR_MS) fs.rmSync(file, { force: true })
    }
  } catch (error) {
    console.warn('[bridge] Could not remove unused draft attachments', error instanceof Error ? error.message : error)
  }
}
