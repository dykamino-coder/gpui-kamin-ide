// Codex keeps a thread in its home: the rollout file under sessions/ (or
// archived_sessions/) and its rows in the home's databases. Its app-server's
// `thread/delete` removes all of them, with the thread's spawned subagents.
// The outcome is the fact on disk, as for agy: deletion succeeded once no
// rollout of the thread is left. A thread codex never stored (a Claude or agy
// conversation id) has no rollout, and the app-server is not started for it.

import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { warnLog } from '../logging'
import { ConversationDeletionError } from './deletion-error'

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type CodexRequest = (method: string, params: unknown) => Promise<unknown>

export async function forgetCodexThread(home: string, threadId: string, request: CodexRequest): Promise<void> {
  if (!THREAD_ID.test(threadId) || (await rollouts(home, threadId)).length === 0) return
  let failure: unknown
  await request('thread/delete', { threadId }).catch((error: unknown) => {
    failure = error
  })
  if ((await rollouts(home, threadId)).length === 0) return
  const message = failure instanceof Error ? failure.message : 'the rollout is still there'
  warnLog('Codex conversation not deleted from its home', { error: message.slice(0, 200) })
  throw new ConversationDeletionError('engine', 'Codex could not delete this conversation from its home; try again.', {
    cause: failure,
  })
}

/** Rollout files of a thread: `rollout-<time>-<thread id>.jsonl` in the
 *  dated directories; links are not followed. */
export async function rollouts(home: string, threadId: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory() && depth > 0) await walk(file, depth - 1)
      else if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.includes(`-${threadId}.jsonl`))
        found.push(file)
    }
  }
  for (const root of ['sessions', 'archived_sessions']) await walk(path.join(home, root), 3)
  return found
}
