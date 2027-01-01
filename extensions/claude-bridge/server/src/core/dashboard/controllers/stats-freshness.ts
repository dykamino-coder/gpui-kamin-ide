import { warnLog } from '../../logging'
import { rollupBuildStatus } from '../../stats/database/rollup-source'

// The background sweeper runs every 5 min. A stats request asks for one more,
// throttled, so a burst of dashboard opens can't stack sweeps on top of the
// heavy scans they're waiting for.
let lastRequestSweepAt = 0
export function sweepThrottled(): void {
  const now = Date.now()
  if (now - lastRequestSweepAt < 60_000) return
  lastRequestSweepAt = now
  import('../../stats/jsonl-sweeper')
    .then(({ sweepAll }) => sweepAll())
    .catch((error) => warnLog('dashboard catch-up sweep failed', { error: String(error) }))
}

/** Build progress while the one-time rollup build runs, else null. Until then
 *  stats readers answer with this status instead of scanning raw events. */
export function rollupBuilding() {
  const s = rollupBuildStatus()
  return s.ready ? null : s
}
