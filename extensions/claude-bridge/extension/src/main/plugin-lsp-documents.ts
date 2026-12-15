import fsp from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { READ_FLAGS } from '../../../server/src/shared/bounded-file'

const LARGE_DOCUMENT = 32 * 1024

/** How many documents one plugin language server keeps open for the agent. */
export const LSP_MAX_OPEN_DOCUMENTS = 64
/** How long a diagnostics request waits for the server to publish for the current content. */
export const LSP_DIAGNOSTICS_WAIT_MS = 5000

/** The documents a language server has open, least recently used first, and
 *  their diagnostics. Past the bound the oldest is closed on the server
 *  (didClose) and its text and diagnostics go; diagnostics a server publishes
 *  for a document that is not open (workspace-wide checks) are not kept. */
export class LspDocuments {
  // Keep small files directly. For larger files retain only the digest and
  // original length, not up to 64 entire source files per language server.
  private docs = new Map<string, { key: string; length: number; version: number; stamp?: string }>()
  private reads = new Map<string, { started: number; applied: number; active: number }>()
  // A reopened URI must not accept a delayed report from its previous lifetime.
  private version = 0
  private published = new Map<string, any[]>()
  private waiters = new Map<string, Set<(ready: boolean) => void>>()

  constructor(private readonly cap = LSP_MAX_OPEN_DOCUMENTS) {}

  get open(): string[] {
    return [...this.docs.keys()]
  }

  async syncFile(file: string, uri: string, languageId: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    // Reads for the same URI can overlap across tabs. A later successful
    // read wins, but a failed or cancelled one must not suppress a good read.
    const group = this.reads.get(uri) ?? { started: 0, applied: 0, active: 0 }
    this.reads.set(uri, group)
    const ticket = ++group.started
    group.active++
    try {
      let snapshot = await this.readFile(file, uri, signal)
      // A different read can replace or evict a cache hit while its handle closes.
      if (snapshot.content === undefined && group.applied <= ticket && this.reads.get(uri) === group &&
          this.docs.get(uri)?.stamp !== snapshot.stamp) {
        snapshot = await this.readFile(file, uri, signal, false)
      }
      const { content, stamp } = snapshot
      signal?.throwIfAborted()
      if (this.reads.get(uri) !== group) throw new Error('LSP server closed during file read')
      if (group.applied > ticket || content === undefined) {
        const current = this.docs.get(uri)
        if (!current) throw new Error('LSP document closed during file read')
        this.docs.delete(uri)
        this.docs.set(uri, current)
        group.applied = Math.max(group.applied, ticket)
        return []
      }
      const notifications = this.sync(uri, content, languageId)
      const current = this.docs.get(uri)
      if (current) current.stamp = stamp
      group.applied = ticket
      return notifications
    } finally {
      if (--group.active === 0 && this.reads.get(uri) === group) this.reads.delete(uri)
    }
  }

  private async readFile(file: string, uri: string, signal?: AbortSignal, reuse = true) {
    signal?.throwIfAborted()
    // Open even on a hit so permission changes and deleted files surface.
    // Check metadata on that same descriptor, never on a separate path lookup.
    const handle = await fsp.open(file, READ_FLAGS)
    let stamp: string | undefined
    try {
      const stat = await handle.stat({ bigint: true })
      if (!stat.isFile()) throw new Error('Expected a regular file for LSP')
      if (stat.size > LARGE_DOCUMENT && stat.ino !== 0n) {
        stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
        if (reuse && this.docs.get(uri)?.stamp === stamp) return { stamp }
      }
      return { content: await handle.readFile({ encoding: 'utf8', signal }), stamp }
    } finally {
      await handle.close()
    }
  }

  /** The notifications that bring the server to `content` for `uri`. */
  sync(uri: string, content: string, languageId: string): Array<{ method: string; params: unknown }> {
    const out: Array<{ method: string; params: unknown }> = []
    const length = content.length
    const key = length > LARGE_DOCUMENT ? createHash('sha256').update(content).digest('hex') : content
    const previous = this.docs.get(uri)
    if (previous) this.docs.delete(uri) // re-inserted below: most recently used
    if (!previous) {
      const version = ++this.version
      this.docs.set(uri, { key, length, version })
      for (const [oldest] of this.docs) {
        if (this.docs.size <= this.cap) break
        this.docs.delete(oldest)
        this.published.delete(oldest)
        this.settle(oldest, false)
        out.push({ method: 'textDocument/didClose', params: { textDocument: { uri: oldest } } })
      }
      out.push({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId, version, text: content } } })
    } else if (previous.length !== length || previous.key !== key) {
      const version = ++this.version
      this.docs.set(uri, { key, length, version })
      this.published.delete(uri)
      out.push({ method: 'textDocument/didChange', params: { textDocument: { uri, version }, contentChanges: [{ text: content }] } })
    } else {
      this.docs.set(uri, previous)
    }
    return out
  }

  // Servers may omit the version. A versioned report belongs only to its
  // matching snapshot, even if the latest analysis has already completed.
  setDiagnostics(uri: string, diagnostics: any[], version?: number): void {
    const doc = this.docs.get(uri)
    if (!doc || (version !== undefined && version !== doc.version)) return
    this.published.set(uri, diagnostics)
    this.settle(uri, true)
  }

  /** The server has published diagnostics for the document's current content. */
  ready(uri: string): boolean {
    return this.published.has(uri)
  }

  /** True once ready; false when `ms` pass first, or the document or server goes. */
  whenReady(uri: string, ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false)
    if (this.ready(uri)) return Promise.resolve(true)
    if (!this.docs.has(uri)) return Promise.resolve(false)
    return new Promise(resolve => {
      const cancel = () => done(false)
      const done = (ready: boolean) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        const listeners = this.waiters.get(uri)
        listeners?.delete(done)
        if (listeners?.size === 0) this.waiters.delete(uri)
        resolve(ready)
      }
      const timer = setTimeout(cancel, ms)
      signal?.addEventListener('abort', cancel, { once: true })
      let set = this.waiters.get(uri)
      if (!set) this.waiters.set(uri, set = new Set())
      set.add(done)
    })
  }

  private settle(uri: string, ready: boolean): void {
    const set = this.waiters.get(uri)
    this.waiters.delete(uri)
    for (const done of set ?? []) done(ready)
  }

  diagnostics(uri: string): any[] {
    return this.published.get(uri) ?? []
  }

  /** The server process ended: it holds no documents any more. */
  clear(): void {
    this.reads.clear()
    this.docs.clear()
    this.published.clear()
    for (const uri of [...this.waiters.keys()]) this.settle(uri, false)
  }
}
