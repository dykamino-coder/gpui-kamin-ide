import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { mcpLoading } from '../../signals/connection'
import { formatOpenTimeline, lastOpenPhase, stalledForMs, openTimelineTick } from '../../signals/open-timeline'
import { useLoading } from '../../lib/chat-stands'
import { LoadingCue } from '../common/LoadingCue'
import styles from './JsonlViewer.module.css'

/** A refresh of a chat that may be empty is not named before this long. */
const NAMED_AFTER_MS = 400

// Mounted only while the conversation is empty. A phase mark or clock tick
// should never rebuild the transcript or its folded tool rows.
export function HistoryLoading({ tabId, pct, calm = false }: { tabId: string | null; pct?: number; calm?: boolean }): JSX.Element {
  useLoading()
  const [coverSecs, setCoverSecs] = useState(0)
  const [named, setNamed] = useState(!calm)
  useEffect(() => {
    if (named) return
    const id = window.setTimeout(setNamed, NAMED_AFTER_MS, true)
    return () => window.clearTimeout(id)
  }, [named])
  useEffect(() => {
    const id = window.setInterval(() => setCoverSecs(n => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])

  openTimelineTick.value
  const openLine = formatOpenTimeline(tabId)
  const waitingOn = lastOpenPhase(tabId)
  const stalledSecs = Math.round(stalledForMs(tabId) / 1000)
  if (!named) return <div class={styles.empty} />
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
