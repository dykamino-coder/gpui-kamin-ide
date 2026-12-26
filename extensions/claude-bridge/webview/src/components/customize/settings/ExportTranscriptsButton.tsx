import type { JSX } from 'preact'
import { useState, useEffect } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { showToast } from '../../../signals/toasts'
import { setHostBusy } from '../../../lib/host-ready'
import { isBrowserHost } from '../../../lib/webview-api'
import { Button } from '../../ui/Button'
import { ownErrors } from '../../../lib/own-errors'

type Phase =
  | { k: 'idle' }
  | { k: 'busy'; done: number; total: number; pct: number }
  | { k: 'done'; count: number; dir?: string }

/** Bulk-export every transcript tied to the current token into a chosen folder.
 *  The extension loops the token's sessions and pulls each JSONL in byte-range
 *  batches (so a big transcript can't stall the one-shot path); this button owns
 *  the folder prompt's outcome + per-file progress. */
export function ExportTranscriptsButton(): JSX.Element {
  const bridge = useBridge()
  const [phase, setPhase] = useState<Phase>({ k: 'idle' })

  useEffect(() => bridge.onJsonlDownloadAllProgress((p) => {
    setPhase((cur) => cur.k === 'busy'
      ? { k: 'busy', done: p.fileIndex, total: p.fileTotal, pct: p.size > 0 ? Math.min(100, Math.floor((p.bytes / p.size) * 100)) : 0 }
      : cur)
  }), [])

  const run = async (): Promise<void> => {
    if (phase.k === 'busy') return
    setPhase({ k: 'busy', done: 0, total: 0, pct: 0 })
    // A long export can stall this frame; hold off the crash-watchdog reload.
    setHostBusy(true)
    let res: { success: boolean; dir?: string; count?: number; error?: string }
    try {
      res = await ownErrors(bridge).downloadAllJsonl()
    } catch (error) {
      res = { success: false, error: error instanceof Error ? error.message : 'Download could not be confirmed. Try again.' }
    } finally {
      setHostBusy(false)
    }
    if (!res.success && res.error === 'Cancelled') { setPhase({ k: 'idle' }); return }
    if (res.success) {
      setPhase({ k: 'done', count: res.count ?? 0, dir: isBrowserHost() ? undefined : res.dir })
    } else {
      setPhase({ k: 'idle' })
      showToast({ type: 'error', title: 'Export failed', message: res.error ?? 'Unknown error' })
    }
  }

  useEffect(() => {
    if (phase.k !== 'done') return
    const timer = setTimeout(() => setPhase({ k: 'idle' }), 5000)
    return () => clearTimeout(timer)
  }, [phase])
  const busy = phase.k === 'busy'
  const label = busy
    ? (phase.total > 0 ? `Exporting ${String(phase.done)}/${String(phase.total)} · ${String(phase.pct)}%` : 'Preparing export…')
    : phase.k === 'done' ? `${isBrowserHost() ? "Downloaded" : "Saved"} ${phase.count} log${phase.count === 1 ? "" : "s"}` : 'Download all session logs'
  const icon = busy ? 'fas fa-spinner fa-spin' : phase.k === 'done' ? 'fas fa-check' : 'fas fa-download'

  return (
    <>
      <Button disabled={busy} onClick={() => { void run() }}>
        <i class={icon} style="margin-right:6px" /><span role="status">{label}</span>
      </Button>
      {phase.k === 'done' && phase.dir && <div style="overflow-wrap:anywhere;font-size:var(--fs-xs);color:var(--text-muted)">{phase.dir}</div>}
    </>
  )
}
