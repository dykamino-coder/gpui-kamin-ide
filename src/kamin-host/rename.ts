// Windows indexers and scanners may briefly open a file without delete sharing.
// Bound both the number of retries and the time spent scheduling them. Never
// unlink the destination to make a failed rename succeed.
import { renameSync, type Stats } from "node:fs"
import { lstat, rename } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"

const FIRST_MS = 10
const SECOND_MS = 30
const LAST_MS = 90
export const RETRY_DELAYS_MS: readonly number[] = [FIRST_MS, SECOND_MS, LAST_MS]
const BUDGET_MS = 250
const LIVE_SYNC_BUDGET_MS = 50

function pause(error: unknown, retry: number, deadline: number): number {
  const ms = RETRY_DELAYS_MS[retry]
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")
      || ms === undefined || performance.now() + ms > deadline) throw error
  return ms
}

// User paths can change hands while the host is waiting. Compare directory
// entries, including symlinks, before retrying a move or its rollback.
async function verify(path: string, expected: Stats | null): Promise<void> {
  const entry = await lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  })
  if (!expected && !entry) return
  if (expected && entry && entry.ino !== 0 && expected.ino === entry.ino && expected.dev === entry.dev) return
  const code = expected ? "ESTALE" : "EEXIST"
  throw Object.assign(new Error(`${code}: entry changed while waiting to rename '${path}'`), { code, path })
}

interface Entries { source: Stats; target: Stats | null }

export async function renameWithRetry(src: string, dst: string, entries?: Entries | (() => Promise<void>)): Promise<void> {
  let deadline: number | undefined
  for (let retry = 0; ; retry++) {
    if (typeof entries === "function") await entries()
    try { await rename(src, dst); return }
    catch (error) {
      // The initial native call can itself take longer than the retry budget.
      deadline ??= performance.now() + BUDGET_MS
      await delay(pause(error, retry, deadline))
      if (entries && typeof entries !== "function") {
        await verify(src, entries.source)
        await verify(dst, entries.target)
      }
      if (performance.now() >= deadline) throw error
    }
  }
}

// Live synchronous writes can schedule only the 10 and 30 ms waits.
export function renameWithRetrySync(src: string, dst: string, mode: "live" | "exit" = "live"): void {
  const budget = mode === "exit" ? BUDGET_MS : LIVE_SYNC_BUDGET_MS
  let deadline: number | undefined
  for (let retry = 0; ; retry++) {
    try { renameSync(src, dst); return }
    catch (error) {
      deadline ??= performance.now() + budget
      const ms = pause(error, retry, deadline)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, ms)
      if (performance.now() >= deadline) throw error
    }
  }
}
