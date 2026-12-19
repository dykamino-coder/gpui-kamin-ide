import type { JSX } from 'preact'
import { engineName } from '../../../lib/engine-icon'
import { PluginCompatibilityCard } from './PluginCompatibilityCard'
import { useCompatibility } from './useCompatibility'

const chip = 'padding:2px 8px;background:var(--bg-surface);border-radius:var(--radius-sm);font-size:var(--fs-xs);color:var(--text-secondary)'

/** What each synced plugin gives each engine, and the versions that decide it. */
export function CompatibilityPanel(): JSX.Element {
  const { report, mcp, clientVersion, loading, error, load } = useCompatibility()
  const engines = Object.keys(report?.versions.engines ?? {})
  return (
    <div style="flex:1;display:flex;flex-direction:column;min-height:0;padding:16px;gap:12px;overflow:auto">
      <div style="display:flex;align-items:center;gap:10px">
        <h2 style="margin:0;font-size: var(--fs-md);color:var(--text-primary);font-weight:600;flex:1">
          <i class="fas fa-table-cells" style="margin-right:8px;color:var(--accent-primary)" />
          Plugin and tool compatibility
        </h2>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          style="background:var(--bg-surface);border:1px solid var(--bg-overlay);color:var(--text-primary);padding:4px 12px;border-radius:var(--radius-sm);font-size:var(--fs-sm);cursor:pointer"
        >
          <i class={loading ? 'fas fa-spinner fa-spin' : 'fas fa-rotate'} style="margin-right:6px" />
          Reload
        </button>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:6px" data-testid="compat-versions">
        <span style={chip}>Client {clientVersion ?? 'unknown'}</span>
        {report && <span style={chip}>Server {report.versions.server}</span>}
        {report && engines.map(engine => {
          const status = report.versions.engines[engine as keyof typeof report.versions.engines]
          return (
            <span key={engine} style={chip} title={status?.reason ?? undefined}>
              {engineName(engine)} {status?.available ? status.version ?? 'version unknown' : 'unavailable'}
            </span>
          )
        })}
      </div>

      {error && (
        <div style="padding:10px 14px;background:var(--tint-red-soft-2);border:1px solid var(--tint-red-border-strong);border-radius:var(--radius-sm);color:var(--accent-red);font-size:var(--fs-sm)">
          <i class="fas fa-triangle-exclamation" style="margin-right:8px" />{error}
        </div>
      )}
      {loading && !report && <div style="color:var(--text-muted);font-size:var(--fs-xs)">Loading…</div>}
      {report && report.plugins.length === 0 && (
        <div style="color:var(--text-muted);font-size:var(--fs-sm)">No plugins are synced to the server yet.</div>
      )}
      {report?.plugins.map(plugin => (
        <PluginCompatibilityCard key={plugin.id} plugin={plugin} engines={engines} mcp={mcp.get(plugin.name) ?? []} />
      ))}
    </div>
  )
}
