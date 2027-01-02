// Tools panel: the tools of the active session with the number of calls and the
// time of the last one, newest first. A click shows the uses INSIDE the panel,
// as in the Agents panel (Back returns to the list); the host sends the records
// when asked.
import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { askHost } from '../../lib/page-shown'
import { useEffect, useState } from 'preact/hooks'
import { activeTabId } from '../../signals/tabs'
import { initializing } from '../../signals/ui'
import { linkLost } from '../../signals/lost-link'
import { toolUsageForTab, toolUsageScope, toolUsageVersion } from '../../signals/tool-usage'
import { JsonlToolIcon } from '../jsonl-viewer/JsonlToolIcon'
import { JsonlEntry } from '../jsonl-viewer/JsonlEntry'
import type { JsonlEntryData } from '../../types/jsonl'
import { useBridge } from '../../hooks/useBridge'
import { EmptyState } from '../ui/EmptyState'
import { WaitingCue } from '../common/WaitingCue'
import styles from './ToolsUsagePanel.module.css'

function lastCallLabel(ts: string): string {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const sameDay = new Date().toDateString() === d.toDateString()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hm : `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${hm}`
}

export function ToolsUsagePanel(): JSX.Element {
  const tabId = activeTabId.value
  return <SessionToolUsage key={tabId ?? undefined} tabId={tabId} />
}

function SessionToolUsage({ tabId }: { tabId: string | null }): JSX.Element {
  const bridge = useBridge()
  const [selected, setSelected] = useState<string | null>(null)
  const [entries, setEntries] = useState<JsonlEntryData[]>([])
  const [loading, setLoading] = useState(false)
  void toolUsageVersion.value
  const usage = toolUsageForTab(tabId)
  const scope = tabId && toolUsageScope(tabId)
  const calls = usage.find(tool => tool.name === selected)?.count
  useEffect(() => {
    if (tabId) askHost(() => bridge.requestBoundaries?.(tabId))
  }, [tabId])

  // The command claude-bridge.openToolUsage (end-to-end tests) opens the same view.
  useEffect(() => bridge.onToolUsageOpen((name) => { setSelected(name) }), [])
  useEffect(() => {
    if (!selected || !tabId) { setEntries([]); return }
    let dead = false
    setLoading(true)
    const show = (rows: unknown[]) => {
      if (dead) return
      setEntries(rows as JsonlEntryData[])
      setLoading(false)
    }
    void bridge.getToolUsageEntries(tabId, selected).then(show, () => show([]))
    return () => { dead = true }
  }, [selected, tabId])

  if (selected) {
    return (
      <div style="display:flex;flex-direction:column;flex:1;min-height:0">
        <div class={styles.head}>
          <Button
            onClick={() => { setSelected(null) }}
            class={styles.back}
          >
            <i class="fas fa-arrow-left" aria-hidden="true" /> Tools
          </Button>
          <span class={styles.title}>
            <JsonlToolIcon toolName={selected} />
            {selected}
            <span class={styles.time}>
              {scope === 'complete' && calls !== undefined && ` · ${calls} ${calls === 1 ? 'call' : 'calls'} total`}
              {' · Recent entries only'}
            </span>
          </span>
        </div>
        {loading ? <WaitingCue title="Loading…" /> : (
          <div style="flex:1;overflow-y:auto;min-height:0;padding:0 2px">
            {entries.length === 0
              ? <div class={styles.note}>No calls of this tool in the loaded window.</div>
              : entries.map((entry, i) => <JsonlEntry key={i} entry={entry} />)}
          </div>
        )}
      </div>
    )
  }

  if (!tabId && initializing.value) return <WaitingCue since={0} title="Loading tool history…" />
  if (!tabId) return <EmptyState title="No active session." />
  if (usage.length === 0) {
    // Nothing comes without the server, for as long as it is away.
    if (scope === 'loading' && linkLost(tabId)) return <EmptyState title="No connection to the Bridge server." />
    if (scope === 'loading') return <WaitingCue title="Loading tool history…" />
    if (scope === 'window') return <EmptyState title="No calls in the loaded window." />
    return <EmptyState title="No tool calls yet." />
  }

  const total = usage.reduce((s, u) => s + u.count, 0)
  const failed = usage.reduce((s, u) => s + u.failed, 0)
  return (
    <div style="display:flex;flex-direction:column;gap:2px">
      <div class={styles.sum}>
        {usage.length} {usage.length === 1 ? 'tool' : 'tools'} · {total} {total === 1 ? 'call' : 'calls'}
        {scope !== 'complete' && (scope === 'loading' ? ' · Loading tool history…' : ' · Loaded window only')}
        {failed > 0 && <span class="tool-usage-failed" style="color:var(--accent-red)"> · {failed} failed</span>}
      </div>
      {usage.map((u) => (
        <Button size="bare"
          key={u.name}
          title={`Show recent ${u.name} calls`}
          onClick={() => { setSelected(u.name) }}
          class={styles.row}
        >
          <JsonlToolIcon toolName={u.name} />
          <span class={styles.name}>{u.name}</span>
          <span class={styles.time}>{lastCallLabel(u.lastTs)}</span>
          {u.failed > 0 && (
            <span class={`tool-usage-failed ${styles.failed}`} title={`${u.failed} failed`}>
              <i class="fas fa-circle-xmark" aria-hidden="true" /> {u.failed}
            </span>
          )}
          <span class={styles.count}>{u.count}</span>
        </Button>
      ))}
    </div>
  )
}
