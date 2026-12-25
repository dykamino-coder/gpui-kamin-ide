import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { mcpLoading } from '../../signals/connection'
import { formatOpenTimeline, lastOpenPhase, stalledForMs, openTimelineTick } from '../../signals/open-timeline'
import { LoadingCue } from '../common/LoadingCue'
import styles from './JsonlViewer.module.css'

// Mounted only while the conversation is empty. A phase mark or clock tick
// should never rebuild the transcript or its folded tool rows.
export function HistoryLoading({ tabId, pct }: { tabId: string | null; pct?: number }): JSX.Element {
  const [coverSecs, setCoverSecs] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => setCoverSecs(n => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])

  openTimelineTick.value
  const openLine = formatOpenTimeline(tabId)
  const waitingOn = lastOpenPhase(tabId)
  const stalledSecs = Math.round(stalledForMs(tabId) / 1000)
  return (
    <div class={styles.empty}>
      <LoadingCue
        title="Loading conversation…"
        pct={pct}
        sub={
          mcpLoading.value
            ? 'Connecting MCP servers and replaying this session'
            : "Replaying this session's messages and tool calls"
        }
      >
        {coverSecs >= 3 && (
          <div style="margin-top:12px;max-width:420px;text-align:center">
            <div style="color:var(--text-disabled);font-size:var(--fs-code);font-family:var(--font-mono,monospace);line-height:1.6;word-break:break-word">
              {openLine}
            </div>
            <div style="color:var(--text-muted);font-size:var(--fs-xs);margin-top:4px">
              waiting on <b>{waitingOn}</b> for {stalledSecs}s
            </div>
          </div>
        )}
      </LoadingCue>
    </div>
  )
}
