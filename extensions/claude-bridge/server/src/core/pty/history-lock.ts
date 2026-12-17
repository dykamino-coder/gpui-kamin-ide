// The Claude CLI's lock on its prompt history. The CLI flushes new prompts
// into ~/.claude/history.jsonl, and prunes or purges it, only while holding
// a proper-lockfile lock on the file (`lock(file, { stale: 10_000 })`, seen in
// Claude Code 2.x): the directory `<file>.lock`, created atomically by mkdir,
// its mtime refreshed while held, and taken over by others once older than
// the stale limit. Bridge takes the same lock to rewrite the file, so no CLI
// append lands between its read and its replacement.

import fsp from 'node:fs/promises'
import { registeredTimers } from '../utils/registered-timers'

const { clearInterval, setInterval, setTimeout } = registeredTimers('core.pty.history-lock')

export const HISTORY_LOCK_STALE_MS = 10_000
const WAIT_MS = 5_000
const RETRY_MS = 50

export async function withHistoryLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    try {
      await fsp.mkdir(lock)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const held = await fsp.stat(lock).catch(() => null)
    // A holder that died leaves its lock; past the stale limit anyone takes over.
    if (held && Date.now() - held.mtimeMs > HISTORY_LOCK_STALE_MS) {
      await fsp.rmdir(lock).catch(() => undefined)
      continue
    }
    if (Date.now() >= deadline) throw new Error('The prompt history is locked by another process')
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
  }
  // Keep the lock fresh for others while the rewrite runs.
  const refresh = setInterval(() => {
    const now = new Date()
    void fsp.utimes(lock, now, now).catch(() => undefined)
  }, HISTORY_LOCK_STALE_MS / 2)
  try {
    return await work()
  } finally {
    clearInterval(refresh)
    await fsp.rmdir(lock).catch(() => undefined)
  }
}
