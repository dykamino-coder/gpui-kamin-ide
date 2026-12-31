// Files of the draft store that need care when it is read (draft-state.ts).
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { retryHeld } from '@kamin/bridge-client/node'
import { enqueueState, jsonChunks, replaceFile, syncParent } from './state-writer.js'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

/** Take both positions synchronously. A move never holds one file while
 * trying to join the back of the other queue. */
export function draftTransaction<T>(files: string[], run: () => Promise<T>): Promise<T> {
  const keys = [...new Set(files)]
  let release!: () => void, value!: T
  const ready = new Promise<void>(resolve => { release = resolve })
  let remaining = keys.length
  const commit = ready.then(async () => { value = await run() })
  const jobs = keys.map(file => enqueueState(file, () => {
    if (!--remaining) release()
    return commit
  }))
  return Promise.all(jobs).then(() => value)
}

export async function encodeDraft(input: unknown) {
  let json = '', bytes = 0
  const hash = createHash('sha256')
  for await (const part of jsonChunks(input)) {
    hash.update(part)
    bytes += Buffer.byteLength(part)
    json += part
  }
  return { json, bytes, hash: hash.digest('hex') }
}

export class DraftManifests {
  private readonly known = new WeakMap<WorkspaceDraft['attachments'], { hash: string; bytes: number; json?: string }>()
  readonly persisted = new Set<string>()
  constructor(private readonly directory: string) {}

  get(items: WorkspaceDraft['attachments']) {
    let entry = this.known.get(items)
    if (!entry) {
      // Cold load and the empty record. New attachment arrays are encoded
      // cooperatively by prepare before they enter the committed set.
      const json = JSON.stringify(items)
      const hash = createHash('sha256').update(json).digest('hex')
      entry = { hash, bytes: Buffer.byteLength(json), json: this.persisted.has(hash) ? undefined : json }
      this.known.set(items, entry)
    }
    return entry
  }

  async prepare(items: WorkspaceDraft['attachments']) {
    if (!this.known.has(items)) this.known.set(items, await encodeDraft(items))
    return this.get(items)
  }

  async write(items: WorkspaceDraft['attachments']) {
    const entry = this.get(items)
    if (!this.persisted.has(entry.hash)) {
      const file = path.join(this.directory, entry.hash + '.json')
      await enqueueState(file, async () => {
        if (this.persisted.has(entry.hash)) return
        await fs.promises.mkdir(this.directory, { recursive: true, mode: 0o700 })
        await replaceFile(file, entry.json!)
        this.persisted.add(entry.hash)
      }, entry.hash)
    }
    entry.json = undefined
  }
}

const MAX_STORE = 32 * 1024 * 1024
export function isActive(draft: WorkspaceDraft): boolean {
  return !!draft.text || draft.attachments.length > 0
}

/** Charge the committed set, excluding both names replaced by a transfer.
 * Empty CAS records have a separate disk budget so clearing always frees a slot. */
export class DraftSizes extends Map<string, { bytes: number; physical: number }> {
  // Other chats can commit while this one syncs. Keep the larger reservation
  // until a failed replacement can no longer restore the previous charge.
  reserve(id: string, next: { bytes: number; physical: number }, from?: string) {
    this.check(next, id, from)
    const old = this.get(id)
    this.set(id, { bytes: Math.max(old?.bytes ?? 0, next.bytes), physical: Math.max(old?.physical ?? 0, next.physical) })
    return (ok: boolean) => {
      if (ok) this.set(id, next)
      else if (old) this.set(id, old)
      else this.delete(id)
    }
  }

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

  async begin(from: string, to: string, revision: number) {
    await replaceFile(path.join(this.directory, from + '.move'), JSON.stringify({ to, revision }))
  }

  async finish(from: string) {
    const file = path.join(this.directory, from + '.move')
    await retryHeld(() => fs.promises.rm(file, { force: true }))
    await syncParent(file)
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
      if (revisionOf(to) >= revision) drop(from)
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
  void enqueueState(file, () => retryHeld(() => fs.promises.rename(file, file + DAMAGED))).catch(() => {})
}

/** Attachments no draft names any more. Kept while a set-aside draft may name them. */
export function removeUnusedManifests(manifests: string, drafts: string, used: ReadonlySet<string>, now = Date.now()): void {
  try {
    if (!fs.existsSync(manifests)) return
    if (fs.existsSync(drafts) && fs.readdirSync(drafts).some((name) => name.endsWith(DAMAGED))) return
    for (const name of fs.readdirSync(manifests)) {
      if (used.has(name.replace(/\.json$/, ''))) continue
      const file = path.join(manifests, name)
      if (now - fs.statSync(file).mtimeMs > UNUSED_FOR_MS) {
        void enqueueState(file, async () => {
          if (now - (await fs.promises.stat(file)).mtimeMs > UNUSED_FOR_MS) await retryHeld(() => fs.promises.rm(file, { force: true }))
        }).catch(error => console.warn('[bridge] Could not remove unused draft attachments', error))
      }
    }
  } catch (error) {
    console.warn('[bridge] Could not remove unused draft attachments', error instanceof Error ? error.message : error)
  }
}
