// What agy keeps of a conversation in its home besides the database and
// brain/<id> that its `conversations clean` and the driver remove
// (antigravity-launch.ts forgetNative).
//
// The conversation's own files (title annotation, presence lock) go at once:
// no agy process uses them once the conversation is deleted. Three files are
// shared by all conversations and written by every running agy with no lock
// Bridge could take: the summary cache (title and a preview of the first
// prompt), the last-conversation pointers per workspace, and the prompt
// history (by workspace: the Bridge session directory, which the deletion
// removes with everything in it). Editing them under a live agy could lose
// its write or have ours overwritten, so these edits wait in a durable queue
// until no agy process of this server runs (one server per agy home:
// antigravity-home.ts lock) and are applied then.

import { readSettingFile, isObject, decodeSetting } from '../utils/json-store'
import { absent } from '../utils/file-state'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { getDataDir } from '../stats/database/lifecycle'
import { warnLog } from '../logging'
import { rewriteJsonLines } from './conversation-traces'
import { replaceFile } from '../utils/replace-file'

const parts = ['metadata', 'links', 'history'] as const
type Part = (typeof parts)[number]
interface Pending {
  remaining?: Part[]
  appDir: string
  workspace: string
  id: string
}

let running = 0
let flushing: Promise<void> | null = null

/** Counts a running agy process (a chat's CLI or a short command); the
 *  returned release runs the queued edits once none is left. */
export function agyProcessStarted(): () => void {
  running++
  let released = false
  return () => {
    if (released) return
    released = true
    running--
    if (running === 0) void flushAntigravityForgets()
  }
}

export async function forgetAntigravityTraces(appDir: string, workspace: string, id: string): Promise<void> {
  const queue = readQueue()
  if (!queue.some((entry) => entry.appDir === appDir && entry.id === id && entry.workspace === workspace))
    writeQueue([...queue, { appDir, workspace, id }])
  await fsp.rm(path.join(appDir, 'annotations', `${id}.pbtxt`), { force: true })
  await fsp.rm(path.join(appDir, 'presence', `${id}.lock`), { force: true })
  if (running === 0) await flushAntigravityForgets()
}

/** Applies the queued edits while no agy runs; what fails stays queued. */
export async function flushAntigravityForgets(): Promise<void> {
  // A run that already read the queue may miss an entry added since.
  while (flushing) await flushing
  flushing = (async () => {
    // Snapshot once. Merge progress into the current queue so concurrent
    // enqueues survive. Never retry an entry in the same pass.
    for (const entry of readQueue()) {
      if (running > 0) return
      const remaining = await forgetShared(entry)
      const queue = readQueue().filter((other) => !same(other, entry))
      if (remaining.length) queue.push({ ...entry, remaining })
      writeQueue(queue)
    }
  })()
    .catch((error) => warnLog('Antigravity deletion queue unavailable', { error: String(error) }))
    .finally(() => {
      flushing = null
    })
  return flushing
}

const same = (a: Pending, b: Pending) => a.appDir === b.appDir && a.workspace === b.workspace && a.id === b.id

async function forgetShared({ appDir, workspace, id, remaining }: Pending): Promise<Part[]> {
  const place = path.resolve(workspace)
  const clean = {
    metadata: () =>
      rewriteJsonFile(path.join(appDir, 'cache', 'conversation_metadata.json'), (data) => {
        const conversations = (data as { conversations?: Record<string, unknown> }).conversations
        if (!conversations || typeof conversations !== 'object' || !Object.hasOwn(conversations, id)) return false
        delete conversations[id]
        return true
      }),
    links: () =>
      rewriteJsonFile(path.join(appDir, 'cache', 'last_conversations.json'), (data) => {
        const map = data as Record<string, unknown>
        const stale = Object.keys(map).filter((key) => map[key] === id || path.resolve(key) === place)
        for (const key of stale) delete map[key]
        return stale.length > 0
      }),
    // The directory's own name (a UUID) finds the candidate lines whatever
    // escaping agy's encoder used for the rest of the path; the parsed path decides.
    history: () =>
      rewriteJsonLines(path.join(appDir, 'history.jsonl'), [path.basename(place)], (entry) => {
        const line = (entry as { workspace?: unknown }).workspace
        return typeof line === 'string' && path.resolve(line) === place
      }),
  }
  const todo =
    Array.isArray(remaining) && remaining.length && remaining.every((key) => parts.includes(key))
      ? parts.filter((key) => remaining.includes(key))
      : parts
  const failed: Part[] = []
  for (const part of todo) {
    try {
      await clean[part]()
    } catch (error) {
      failed.push(part)
      warnLog('Antigravity cache of a deleted conversation not cleaned yet', { part, error: String(error) })
    }
  }
  return failed
}

/** A cache agy rewrites as a whole: an unreadable one is left to agy. */
async function rewriteJsonFile(file: string, change: (data: unknown) => boolean): Promise<void> {
  const text = await fsp.readFile(file).catch(absent)
  if (text === undefined) return
  const data = decodeSetting(text)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid shared cache')
  if (!change(data)) return
  const temporary = `${file}.${String(process.pid)}.deleting`
  try {
    await fsp.writeFile(temporary, JSON.stringify(data, null, 2), { mode: 0o600 })
    await fsp.rename(temporary, file)
  } finally {
    await fsp.rm(temporary, { force: true })
  }
}

function queueFile(): string {
  return path.join(getDataDir(), 'antigravity-forget-pending.json')
}

function validEntry(entry: unknown): entry is Pending {
  return (
    isObject(entry) && [entry.id, entry.appDir, entry.workspace].every((v) => typeof v === 'string' && v.length > 0)
  )
}

function readQueue(): Pending[] {
  return (
    readSettingFile(
      queueFile(),
      (value): value is Pending[] => Array.isArray(value) && value.every(validEntry),
      (value) => (Array.isArray(value) ? value.filter(validEntry) : undefined),
    ) ?? []
  )
}

function writeQueue(queue: Pending[]): void {
  const file = queueFile()
  if (queue.length === 0) {
    fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  replaceFile(file, JSON.stringify(queue))
}
