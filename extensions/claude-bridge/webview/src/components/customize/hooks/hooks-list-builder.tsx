// Group/sort/filter helpers for the ActiveHooks list column.
// Extracted from ActiveHooks.tsx (Sprint 5 / Stage E1).

import type { JSX } from 'preact'
import { prettifyPluginName } from '../../../utils/prettify-plugin-name'
import { TypeChip } from './HookChips'
import { commandSummary, eventDescription, matchDescription } from './hook-display'
import type { FlatHook } from './HookDetail'

export function hookKey(fh: FlatHook, idx: number): string {
  return fh.id ?? `${fh.event}:${fh.matcher ?? ''}:${idx}`
}

export function filterHooks(flat: FlatHook[], filter: string): FlatHook[] {
  const q = filter.toLowerCase()
  if (!q) return flat
  return flat.filter(fh => {
    const summary = (fh.handler.command || fh.handler.prompt || fh.handler.url || '').toLowerCase()
    return fh.event.toLowerCase().includes(q)
      || (fh.matcher ?? '').toLowerCase().includes(q)
      || fh.source.kind.toLowerCase().includes(q)
      || fh.source.pluginId?.toLowerCase().includes(q)
      || fh.handler.args?.some(arg => arg.toLowerCase().includes(q))
      || eventDescription(fh.event).toLowerCase().includes(q)
      || matchDescription(fh.event, fh.matcher).toLowerCase().includes(q)
      || summary.includes(q)
  })
}

interface GroupedItem { fh: FlatHook; idx: number }
interface Group { title: string; order: number; items: GroupedItem[] }

export function groupHooks(filtered: FlatHook[]): Array<[string, Group]> {
  const groups: Record<string, Group> = {}
  filtered.forEach((fh, idx) => {
    let key: string, title: string, order: number
    if (fh.off) {
      key = 'off'; title = 'Turned off'; order = 500
    } else if (fh.source.kind === 'plugin' && fh.source.pluginId) {
      key = `plugin:${fh.source.pluginId}`
      title = prettifyPluginName(fh.source.pluginId.split('@')[0] || fh.source.pluginId)
      order = 100
    } else if (fh.source.kind === 'project') {
      key = 'project'; title = 'Project hooks'; order = 10
    } else if (fh.source.kind === 'user') {
      key = 'user'; title = 'User hooks'; order = 0
    } else if (fh.source.kind === 'bridge') {
      key = 'bridge'; title = 'Bridge built-ins'; order = 200
    } else if (fh.source.kind === 'library') {
      key = 'library'; title = 'Library templates'; order = 300
    } else {
      key = fh.source.kind || 'other'; title = fh.source.kind || 'Other'; order = 400
    }
    if (!groups[key]) groups[key] = { title, order, items: [] }
    groups[key].items.push({ fh, idx })
  })
  return Object.entries(groups).sort(([, a], [, b]) =>
    a.order !== b.order ? a.order - b.order : a.title.localeCompare(b.title)
  )
}

interface RowProps {
  fh: FlatHook
  selected: boolean
  onSelect: () => void
}

export function HookListRow({ fh, selected, onSelect }: RowProps): JSX.Element {
  const summary = commandSummary(fh.handler)
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      style={`
        width:100%;text-align:left;display:flex;flex-direction:column;gap:4px;
        padding:8px 12px;border:none;cursor:pointer;
        background:${selected ? 'var(--bg-surface)' : 'transparent'};
        border-radius:var(--radius-sm);
        transition:background var(--transition-fast);
      `}
      onMouseEnter={(e: any) => { if (!selected) e.currentTarget.style.background = 'var(--tint-muted-soft)' }}
      onMouseLeave={(e: any) => { if (!selected) e.currentTarget.style.background = 'transparent' }}
    >
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <strong style="color:var(--text-primary);font-size:var(--fs-sm)">{eventDescription(fh.event)}</strong>
        <TypeChip type={fh.handler.type} />
      </div>
      <span style="font-size:var(--fs-xs);color:var(--text-secondary);overflow-wrap:anywhere">
        {matchDescription(fh.event, fh.matcher)}
      </span>
      <code style="display:block;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;width:100%;font-size:var(--fs-xs);color:var(--text-secondary)">
        {summary}
      </code>
    </button>
  )
}
