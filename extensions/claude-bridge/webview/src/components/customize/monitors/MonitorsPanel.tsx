import { Choices, Choice } from '../../ui/Choices'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { isBrowserHost } from '../../../lib/webview-api'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { MonitorLog, type MonitorLine, type MonitorError } from '@kamin/bridge-contracts/monitor-log'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../../hooks/useBridge'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { PanelError } from '../../ui/PanelError'
import styles from './MonitorsPanel.module.css'
import { errorText, ownErrors } from '../../../lib/own-errors'

type Monitor = Awaited<ReturnType<KaminBridgeApi['listMonitors']>>[number]

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export function MonitorsPanel(): JSX.Element {
  const bridge = useBridge()
  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [failure, setFailure] = useState<MonitorError | null>(null)
  const retry = useRef<() => void>(() => {})

  useEffect(() => {
    let disposed = false
    let running = false
    let queued = false
    // Starting or closing a tab emits one event per monitor. Keep a single
    // request in flight and discard the snapshot if it changed during the read.
    async function refreshList(): Promise<void> {
      if (disposed) return
      if (running) { queued = true; return }
      running = true
      do {
        queued = false
        try {
          const list = (await ownErrors(bridge).listMonitors()) ?? []
          if (disposed || queued) continue
          setMonitors(list)
          setSelectedId(id => list.some(item => item.id === id) ? id : list[0]?.id ?? null)
          setLoadError(null)
        } catch (error) {
          if (!disposed && !queued) setLoadError(errorText(error))
        }
      } while (queued && !disposed)
      running = false
      if (!disposed) setLoading(false)
    }
    retry.current = refreshList
    const offStart = bridge.onMonitorStarted(refreshList)
    const offStop = bridge.onMonitorStopped(refreshList)
    const offStatus = bridge.onMonitorStatus(refreshList)
    const offError = bridge.onMonitorError(setFailure)
    void refreshList()
    return () => { disposed = true; offStart(); offStop(); offStatus(); offError() }
  }, [bridge])

  const current = monitors.find(m => m.id === selectedId) || null

  return (
    <div class={styles.panel}>
      <h2 class={styles.title}>Plugin monitors</h2>
      <p class={styles.subtitle}>{isBrowserHost() ? 'Long-running background processes declared by enabled plugins. Each starts with an agent session and stops when that session is explicitly closed. Closing this browser page leaves the session running.' : 'Long-running background processes declared by enabled plugins. Each spawns when a tab opens and dies when it closes.'}</p>

      {failure && <div class={styles.failure} role="alert">
        <span>{failure.pluginId} · {failure.monitorName} — {failure.error}</span>
        <Button size="icon" variant="ghost" aria-label="Dismiss monitor error" onClick={() => setFailure(null)}>×</Button>
      </div>}
      {loadError && <PanelError message={loadError} kept={monitors.length > 0} onRetry={() => { setLoading(true); retry.current() }} />}
      {loading && monitors.length === 0 ? (
        <ListSkeleton rows={4} />
      ) : loadError && monitors.length === 0 ? null : monitors.length === 0 ? (
        <div class={styles.empty}>No active monitors.</div>
      ) : (
        <>
          <Choices class={styles.chips} label="Monitors">
            {monitors.map(m => (
              <Choice chosen={m.id === selectedId}
                key={m.id}
                class={`${styles.chip} ${styles[`chip-${m.status}`] ?? ''}`}
                onClick={() => setSelectedId(m.id)}
                title={`${m.pluginName} · ${m.status} · ${m.description || m.monitorName}`}
              >
                <span class={styles.dot} />
                <span class={styles.chipLabel}>{m.monitorName}</span>
                <span class={styles.chipPlugin}>@{m.pluginName}</span>
              </Choice>
            ))}
          </Choices>

          {current && (
            <div class={styles.detailHeader}>
              <div>
                <div class={styles.monitorName}>{current.monitorName}</div>
                <div class={styles.monitorMeta}>
                  plugin: {current.pluginId} · status: {current.status}
                  {current.exitCode != null && ` · exit code: ${current.exitCode}`}
                </div>
                {current.description && <div class={styles.monitorDesc}>{current.description}</div>}
                <div class={styles.monitorCmd}><code>{current.command}</code></div>
              </div>
            </div>
          )}

          {current && <MonitorOutput key={JSON.stringify([current.id, current.startedAt])} id={current.id} />}
        </>
      )}
    </div>
  )
}

function MonitorOutput({ id }: { id: string }): JSX.Element {
  const bridge = useBridge()
  const [ring] = useState(() => new MonitorLog())
  const [log, setLog] = useState<MonitorLine[]>([])
  const [failed, setFailed] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)

  useLayoutEffect(() => {
    let active = true
    let frame: number | undefined
    function render() {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        if (active) setLog(ring.toArray())
      })
    }
    const off = bridge.onMonitorOutput(payload => {
      if (payload.id !== id || !active) return
      ring.add(payload.entry)
      render()
    })
    void ownErrors(bridge).getMonitorLog(id).then(entries => {
      if (!active) return
      ring.prependHistory(entries ?? [])
      setFailed(null)
      render()
    }).catch((error) => { if (active) setFailed(errorText(error)) })
    return () => {
      active = false
      off()
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [id, bridge, attempt, ring])

  useEffect(() => {
    const el = listRef.current
    if (!el || !stickToBottom.current) return
    el.scrollTop = el.scrollHeight
  }, [log])

  function handleScroll(): void {
    const el = listRef.current
    if (!el) return
    stickToBottom.current = (el.scrollHeight - el.scrollTop - el.clientHeight) < 24
  }

  return <>
    {failed && <PanelError message={failed} kept onRetry={() => setAttempt(n => n + 1)} />}
    <div class={styles.log} ref={listRef} onScroll={handleScroll}>
      {log.length === 0 && <div class={styles.logEmpty}>No output yet.</div>}
      {log.map((e, i) => (
        <div key={e.seq ?? i} class={`${styles.row} ${styles[`stream-${e.stream}`] ?? ''}`}>
          <span class={styles.ts}>{formatTime(e.ts)}</span>
          <span class={styles.stream}>{e.stream}</span>
          <span class={styles.text}>{e.text}</span>
        </div>
      ))}
    </div>
  </>
}
