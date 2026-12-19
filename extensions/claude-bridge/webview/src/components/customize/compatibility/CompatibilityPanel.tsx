import type { JSX } from 'preact'
import type { CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'
import { engineName } from '../../../lib/engine-icon'
import { activeTabId, tabs } from '../../../signals/tabs'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { PanelError } from '../../ui/PanelError'
import { PluginCompatibilityCard } from './PluginCompatibilityCard'
import { useCompatibility } from './useCompatibility'

const chip = 'padding:2px 8px;background:var(--bg-surface);border-radius:var(--radius-sm);font-size:var(--fs-xs);color:var(--text-secondary)'
const note = 'padding:8px 12px;background:var(--bg-mantle);border:1px solid var(--bg-surface);border-radius:var(--radius-sm);color:var(--text-secondary);font-size:var(--fs-xs)'

const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || cwd

/** Whose plugins the view shows: a chat in that folder gets exactly these. */
function ScopeNote({ cwd, report }: { cwd: string | undefined; report: CompatibilityReport | null }): JSX.Element {
  if (!cwd)
    return (
      <div style={note} data-testid="compat-scope">
        <i class="fas fa-circle-info" style="margin-right:6px" />
        No chat folder is open, so this shows your user-level plugins only. Open a chat in a project to include its plugins.
      </div>
    )
  const project = report?.scope.kind === 'project'
  return (
    <div style={note} data-testid="compat-scope" title={cwd}>
      <i class={project ? 'fas fa-folder' : 'fas fa-user'} style="margin-right:6px" />
      {!report
        ? `For a chat in ${folderName(cwd)}.`
        : project
          ? `Plugins of the project ${folderName(cwd)}, as a chat there gets them.`
          : `The project ${folderName(cwd)} has no plugins of its own synced, so a chat there gets your user-level plugins, shown here.`}
    </div>
  )
}

/** What each synced plugin gives each engine, and the versions that decide it. */
export function CompatibilityPanel(): JSX.Element {
  const cwd = tabs.value.find(tab => tab.id === activeTabId.value)?.cwd || undefined
  const { report, mcp, waiting, clientVersion, loading, error, load } = useCompatibility(cwd)
  const engines = Object.keys(report?.versions.engines ?? {})
  return (
    <div style="flex:1;display:flex;flex-direction:column;min-height:0;padding:16px;gap:12px;overflow:auto">
      <div style="display:flex;align-items:center;gap:10px">
        <h2 style="margin:0;font-size: var(--fs-md);color:var(--text-primary);font-weight:600;flex:1">
          <i class="fas fa-table-cells" style="margin-right:8px;color:var(--accent-primary)" />
          Plugin and tool compatibility
        </h2>
        <Button icon={loading ? 'fa-spinner fa-spin' : 'fa-rotate'} disabled={loading} onClick={() => void load()}>
          Reload
        </Button>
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

      <ScopeNote cwd={cwd} report={report} />

      {error ? (
        <PanelError message={error} onRetry={() => void load()} />
      ) : loading && !report ? (
        <ListSkeleton rows={4} />
      ) : report && report.plugins.length === 0 ? (
        <EmptyState
          icon="fa-puzzle-piece"
          title="No plugins are synced to the server."
          hint="Install or enable a plugin in Customize › Plugins; it shows here once it has synced."
        />
      ) : (
        report?.plugins.map(plugin => (
          <PluginCompatibilityCard
            key={plugin.id}
            plugin={plugin}
            engines={engines}
            mcp={mcp.get(plugin.name) ?? []}
            waiting={waiting.get(plugin.id)}
          />
        ))
      )}
    </div>
  )
}
