// Keeps the statistics up with the transcripts: all of them at the start of the
// server and every five minutes (chats nothing watches, a `claude` run outside
// Bridge), and one at once when its chat asks. How a file is read:
// ./sweep-file.ts.
import { debugLog, warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import { rescanCodexTranscriptsOnce } from './codex-rescan'
import { getDb } from './database/lifecycle'
import { fillPastModelsOnce } from './model-estimates'
import { sweepCache, type JsonlFileInfo } from './sweep-cache'
import { SWEEP_BATCH_BYTES, sweepFile, type SweepResult } from './sweep-file'
import { listTranscripts, withModifiedTimes } from './sweep-files'
import { errorText } from '@kamin/bridge-contracts/error-text'

const { clearInterval, setInterval, setTimeout } = registeredTimers('core.stats.jsonl-sweeper')

/** What one turn of a file reads. History may be late: a turn is large enough to
 *  be worth its queries, and then the other files and the server get theirs. */
export const SWEEP_SLICE_BYTES = SWEEP_BATCH_BYTES
const SWEEP_PAUSE_MS = 100

let running = false
let timer: ReturnType<typeof setInterval> | null = null

/** One turn per file and round, a file at a time. */
export async function sweepAll(): Promise<{ files: number; inserted: number }> {
  if (running) return { files: 0, inserted: 0 }
  running = true
  let files = 0
  let inserted = 0
  try {
    let queue = await filesToSweep()
    while (queue.length > 0) {
      const next: JsonlFileInfo[] = []
      for (const info of queue) {
        const read = await sweepFile(info, SWEEP_SLICE_BYTES).catch((error): SweepResult => {
          warnLog('jsonl-sweeper processOneFile failed', {
            path: info.path,
            error: errorText(error),
          })
          return { inserted: 0 }
        })
        files++
        inserted += read.inserted
        if (read.pending) next.push(info)
        if (read.inserted > 0 || read.pending) await new Promise((resolve) => setTimeout(resolve, SWEEP_PAUSE_MS))
      }
      queue = next
    }
  } finally {
    running = false
  }
  if (files > 0) debugLog('jsonl-sweeper run', { files, inserted })
  return { files, inserted }
}

/** Chats before their subagents, the latest first. */
async function filesToSweep(): Promise<JsonlFileInfo[]> {
  const found = await listTranscripts()
  const chats = found.filter((file) => !file.isSubagent).map((file) => file.path)
  const reset = await rescanCodexTranscriptsOnce(chats).catch((error): string[] => {
    warnLog('codex transcript rescan failed', { error: String(error) })
    return []
  })
  // Unchanged on disk, and yet to be read again from the start.
  for (const file of reset) sweepCache.forget(file)
  await fillPastModelsOnce(await getDb()).catch((error) =>
    warnLog('past model estimates failed', { error: String(error) }),
  )
  return sweepCache.queue(await withModifiedTimes(found))
}

/** One transcript now, beside the sweep of all. */
export function sweepOneByPath(
  filePath: string,
  isSubagent = false,
  parentSessionId: string | null = null,
  maxBytes = SWEEP_SLICE_BYTES,
): Promise<SweepResult> {
  return sweepFile({ path: filePath, isSubagent, parentSessionId }, maxBytes).catch((error) => {
    warnLog('sweepOneByPath failed', { filePath, error: String(error) })
    return { inserted: 0 }
  })
}

export function startJsonlSweeper(intervalMs = 5 * 60_000): void {
  sweepAll().catch((error) => warnLog('initial sweep failed', { error: String(error) }))
  if (timer) clearInterval(timer)
  timer = setInterval(() => {
    sweepAll().catch((error) => warnLog('periodic sweep failed', { error: String(error) }))
  }, intervalMs)
}
