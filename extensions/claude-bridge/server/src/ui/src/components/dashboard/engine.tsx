// Agent engine in the dashboard: one filter for every stats card, the label
// and badge of an engine, and the `engine` query parameter of the stats API.
// 'claude' is Claude Code CLI; 'codex' is ChatGPT (codex app-server).

import { engineFilter, setEngineFilter, type Engine, type EngineFilterValue } from '../../signals/engine'
import { dashboardEngines, engineLabel } from '../../signals/engines'
export { engineLabel } from '../../signals/engines'
export { engineFilter, setEngineFilter, engineParam, type Engine, type EngineFilterValue } from '../../signals/engine'

export function asEngine(value: unknown): Engine {
  return value === undefined || value === null ? 'claude' : String(value)
}

export function EngineFilterTabs() {
  const current = engineFilter.value
  const options: EngineFilterValue[] = ['all', ...dashboardEngines.value.map((engine) => engine.id)]
  return (
    <div role="group" aria-label="Engine" style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
      {options.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === current}
          onClick={() => setEngineFilter(v)}
          title={v === 'all' ? 'All engines' : `Only ${engineLabel(v)} chats`}
          style={{
            padding: '4px 8px',
            borderRadius: 4,
            border: 'none',
            cursor: 'pointer',
            background: v === current ? 'var(--bg-quaternary)' : 'transparent',
            color: v === current ? 'var(--text-primary)' : 'var(--text-muted)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {v === 'all' ? 'All' : engineLabel(v)}
        </button>
      ))}
    </div>
  )
}

export function EngineBadge({ engine }: { engine: Engine }) {
  const color =
    engine === 'claude' ? 'var(--accent-orange)' : engine === 'codex' ? 'var(--accent-green)' : 'var(--accent-blue)'
  return (
    <span
      title={engineLabel(engine)}
      style={{
        display: 'inline-block',
        padding: '1px 6px',
        borderRadius: 3,
        fontSize: 10,
        fontWeight: 700,
        letterSpacing: '0.03em',
        color,
        border: `1px solid color-mix(in srgb, ${color} 55%, transparent)`,
        background: `color-mix(in srgb, ${color} 10%, transparent)`,
        whiteSpace: 'nowrap',
      }}
    >
      {engineLabel(engine)}
    </span>
  )
}
