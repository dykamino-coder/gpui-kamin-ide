import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ownConversationId, projectsDir } from '../conversation/native-paths'
import { warnLog } from '../logging'
import { runtimeCounter } from '../utils/runtime-counters'
import { branchedOff, startedByClear, transcriptFolder } from './transcript-ancestry'

const CAP = 500
const MAX_FILE_BYTES = 1024 * 1024
const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 512 && ownConversationId(id) === id

/** One server owns its compact map. IO is async; bursts keep one bounded snapshot. */
export function createCompactLinkStore(file: string) {
  const links = new Map<string, string>()
  let loaded = false
  let loading: Promise<void> | undefined
  let writing: Promise<void> | undefined
  let dirty = false
  const insert = (oldId: string, newId: string) => {
    // The newest record names the tip. A link leading back from it would make the
    // answer depend on how many times the chain was followed.
    if (follow(newId) === oldId) links.delete(newId)
    links.delete(oldId)
    links.set(oldId, newId)
    if (links.size > CAP) links.delete(links.keys().next().value!)
  }
  async function load(): Promise<void> {
    await readMap()
    if (loaded && dirty) await flush()
  }
  function readMap(): Promise<void> {
    if (loaded) return Promise.resolve()
    if (loading) return loading
    loading = (async () => {
      let handle: Awaited<ReturnType<typeof fs.open>> | undefined
      try {
        handle = await fs.open(file, 'r')
        const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
        let size = 0
        while (size < buffer.length) {
          const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size)
          if (!bytesRead) break
          size += bytesRead
        }
        await handle.close()
        handle = undefined
        let value: object
        try {
          if (size > MAX_FILE_BYTES) throw new Error('Compact map exceeds read budget')
          const decoded: unknown = JSON.parse(buffer.toString('utf8', 0, size))
          if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('Invalid compact map')
          value = decoded
        } catch {
          const saved = file + '.damaged-' + randomUUID()
          await fs.rename(file, saved)
          warnLog('Damaged compact map set aside', { saved: path.basename(saved) })
          value = {}
        }
        // Records made while the first read was in flight take precedence.
        const recent = [...links]
        links.clear()
        for (const [oldId, newId] of Object.entries(value)) if (validId(oldId) && validId(newId)) insert(oldId, newId)
        for (const [oldId, newId] of recent) insert(oldId, newId)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          warnLog('Compact map read failed', { err: String(error) })
          return
        }
      } finally {
        await handle?.close().catch((error) => warnLog('Compact map close failed', { err: String(error) }))
        loading = undefined
      }
      loaded = true
    })()
    return loading
  }
  function flush(): Promise<void> {
    if (writing) return writing
    writing = (async () => {
      await readMap()
      if (!loaded) return
      while (dirty) {
        dirty = false
        const snapshot = JSON.stringify(Object.fromEntries(links))
        const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`
        try {
          await fs.mkdir(path.dirname(file), { recursive: true })
          await fs.writeFile(tmp, snapshot)
          await fs.rename(tmp, file)
        } finally {
          await fs.unlink(tmp).catch(() => {})
        }
      }
    })()
      .catch((error) => {
        warnLog('Compact map write failed', { err: String(error) })
      })
      .finally(() => {
        writing = undefined
        if (dirty && loaded) return flush()
      })
    return writing
  }
  function follow(from: string): string {
    let id = ownConversationId(from)
    const seen = new Set([id])
    for (let hop = 0; hop < 10; hop++) {
      const next = links.get(id)
      if (!next || seen.has(next)) break
      seen.add(next)
      id = next
    }
    return id
  }
  /** Up to 1.0.197 a chat started by `/clear`, and up to 1.1.7 one made by
   *  `/branch`, was recorded as the successor of the chat it left, which then
   *  opened as the new one. A reopened branch was linked back to its original
   *  the same way. Such links of this chat's chain are dropped before
   *  the chain is followed. */
  async function loadFor(conversationId: string): Promise<void> {
    await load()
    let id = ownConversationId(conversationId)
    if (!links.has(id)) return
    const dir = await transcriptFolder(projectsDir(), id)
    if (!dir) return
    const fileOf = (name: string) => path.join(dir, `${name}.jsonl`)
    for (let hop = 0, next = links.get(id); hop < 10 && next; hop++, id = next, next = links.get(id)) {
      const [previous, following] = [fileOf(id), fileOf(next)]
      const separate = async () =>
        (await startedByClear(previous, following)) || (await branchedOff(previous, following))
      if (!(await separate().catch(() => false))) continue
      links.delete(id)
      dirty = true
      void flush()
      return
    }
  }
  return {
    load,
    loadFor,
    flush,
    follow,
    record(oldId: string, newId: string): void {
      if (!validId(oldId) || !validId(newId)) return
      insert(oldId, newId)
      dirty = true
      void flush()
    },
    counts: () => ({ entries: links.size, readsPending: Number(!!loading), writesPending: Number(!!writing) }),
  }
}

const store = createCompactLinkStore(path.join(os.homedir(), '.claude', 'open-claude-bridge', 'compact-links.json'))
export const loadCompactLinks = store.load
export const loadCompactLinksFor = store.loadFor
export const recordCompactLink = store.record
export const followCompactLinks = store.follow
export const flushCompactLinks = store.flush
runtimeCounter('compactLinkEntries', () => store.counts().entries)
runtimeCounter('compactLinkReadsPending', () => store.counts().readsPending)
runtimeCounter('compactLinkWritesPending', () => store.counts().writesPending)
