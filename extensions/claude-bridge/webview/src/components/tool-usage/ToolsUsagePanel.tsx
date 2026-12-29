// Tools panel: the tools of the active session with the number of calls and the
// time of the last one, newest first. A click shows the uses INSIDE the panel,
// as in the Agents panel (Back returns to the list); the host sends the records
// when asked.
import type { JSX } from 'preact'
import { askHost } from '../../lib/page-shown'
import { useEffect, useState } from 'preact/hooks'
import { activeTabId } from '../../signals/tabs'
import { toolUsageForTab, toolUsageScope, toolUsageVersion } from '../../signals/tool-usage'
import { JsonlToolIcon } from '../jsonl-viewer/JsonlToolIcon'
import { JsonlEntry } from '../jsonl-viewer/JsonlEntry'
import type { JsonlEntryData } from '../../types/jsonl'
import { useBridge } from '../../hooks/useBridge'
import { EmptyState } from '../ui/EmptyState'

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
        <div style="display:flex;align-items:center;gap:8px;padding:4px 6px 8px">
          <button
            type="button"
            onClick={() => { setSelected(null) }}
            style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;background:var(--bg-surface);border:none;border-radius:14px;cursor:pointer;color:var(--text-secondary);font-size:var(--fs-sm)"
          >
            <i class="fas fa-arrow-left" aria-hidden="true" /> Tools
          </button>
          <span style="display:inline-flex;align-items:center;gap:8px;font-weight:600;font-size:var(--fs-sm)">
            <JsonlToolIcon toolName={selected} />
            {selected}
            <span style="color:var(--text-muted-2);font-weight:400">
              {scope === 'complete' && calls !== undefined && ` · ${calls} ${calls === 1 ? 'call' : 'calls'} total`}
              {' · Recent entries only'}
            </span>
          </span>
        </div>
        <div style="flex:1;overflow-y:auto;min-height:0;padding:0 2px">
          {loading
            ? <div style="color:var(--text-disabled);font-size:var(--fs-xs);padding:12px">Loading…</div>
            : entries.length === 0
              ? <div style="color:var(--text-disabled);font-size:var(--fs-xs);padding:12px">No calls of this tool in the loaded window.</div>
              : entries.map((entry, i) => <JsonlEntry key={i} entry={entry} />)}
        </div>
      </div>
    )
  }

  if (!tabId) return <EmptyState title="No active session." />
  if (usage.length === 0) {
    if (scope === 'loading') return <EmptyState title="Loading tool history…" />
    if (scope === 'window') return <EmptyState title="No calls in the loaded window." />
    return <EmptyState title="No tool calls yet." />
  }

  const total = usage.reduce((s, u) => s + u.count, 0)
  const failed = usage.reduce((s, u) => s + u.failed, 0)
  return (
    <div style="display:flex;flex-direction:column;gap:2px">
      <div style="font-size:var(--fs-xs);color:var(--text-muted-2);padding:2px 6px 6px">
        {usage.length} {usage.length === 1 ? 'tool' : 'tools'} · {total} {total === 1 ? 'call' : 'calls'}
        {scope !== 'complete' && (scope === 'loading' ? ' · Loading tool history…' : ' · Loaded window only')}
        {failed > 0 && <span class="tool-usage-failed" style="color:var(--accent-red)"> · {failed} failed</span>}
      </div>
      {usage.map((u) => (
        <button
          key={u.name}
          type="button"
          title={`Show recent ${u.name} calls`}
          onClick={() => { setSelected(u.name) }}
          style="display:flex;align-items:center;gap:8px;padding:6px 8px;background:transparent;border:none;border-radius:8px;cursor:pointer;color:var(--text-secondary);font-size:var(--fs-sm);text-align:left;width:100%"
          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = 'var(--bg-surface)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = 'transparent' }}
        >
          <JsonlToolIcon toolName={u.name} />
          <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{u.name}</span>
          <span style="font-size:var(--fs-xs);color:var(--text-muted-2);white-space:nowrap">{lastCallLabel(u.lastTs)}</span>
          {u.failed > 0 && (
            <span class="tool-usage-failed" title={` failed`} style="font-size:var(--fs-xs);color:var(--accent-red);white-space:nowrap">
              <i class="fas fa-circle-xmark" aria-hidden="true" /> {u.failed}
            </span>
          )}
          <span style="font-size:var(--fs-xs);color:var(--text-muted-2);background:var(--bg-surface);border-radius:9px;padding:1px 7px;min-width:22px;text-align:center">{u.count}</span>
        </button>
      ))}
    </div>
  )
}
