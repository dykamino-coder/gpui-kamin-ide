// Moves what was written from memory to the database file.
//
// Until a CHECKPOINT DuckDB keeps in memory every row written since the last
// one, and the index pages those rows touched: a single inserted event holds
// about 40 MB. Its own checkpoint waits for 16 MB of write-ahead log, which
// takes chats the better part of an hour, and the server held 130-190 MB
// meanwhile. Here it runs once writing has paused, or at 4 MB of log. A
// checkpoint also returns the blocks of dead row versions for reuse, so the
// file does not grow with the churn of a busy day.

import { stat } from 'node:fs/promises'
import { warnLog } from '../../logging'
import { registeredTimers } from '../../utils/registered-timers'
import { compactionFiles } from './compaction-files'
import { getDb, getDuckDbPath } from './lifecycle'

const { clearInterval, setInterval } = registeredTimers('core.stats.database.flush')
const FLUSH_LOG_BYTES = 4 * 1024 * 1024
const FLUSH_CHECK_MS = 30_000

let seen = 0
let timer: ReturnType<typeof setInterval> | null = null

async function logBytes(): Promise<number> {
  try {
    return (await stat(compactionFiles(getDuckDbPath()).wal)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}

let checking: Promise<void> | undefined

/** A delayed sample or checkpoint must not race the next timer tick. */
export function flushStats(): Promise<void> {
  checking ??= checkLog().finally(() => {
    checking = undefined
  })
  return checking
}

/** One check: did writing pause since the last one, or gather enough? */
async function checkLog(): Promise<void> {
  try {
    const bytes = await logBytes()
    const paused = bytes === seen
    seen = bytes
    if (!bytes || (!paused && bytes < FLUSH_LOG_BYTES)) return
    // A write statement: it waits for the single writer's turn (write-lock.ts),
    // so no other write transaction is open. Readers are not held up.
    await (await getDb()).run('CHECKPOINT')
    seen = await logBytes()
  } catch (error) {
    warnLog('[db-maint] flush failed', { error: String(error) })
  }
}

export function startStatsFlush(): void {
  if (timer) clearInterval(timer)
  timer = setInterval(() => void flushStats(), FLUSH_CHECK_MS)
  timer.unref?.()
}
