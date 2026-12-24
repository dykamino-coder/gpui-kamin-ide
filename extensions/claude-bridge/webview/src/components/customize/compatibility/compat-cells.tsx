import type { JSX } from 'preact'
import type { AgentEngineSupport, EngineSupport } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'

const muted = 'color:var(--text-muted);font-size:var(--fs-xs)'

/** Runs, or does not run with the reason, on one engine. */
export function SupportCell({ support }: { support: EngineSupport | undefined }): JSX.Element {
  if (!support) return <span style={muted}>—</span>
  return support.runs ? (
    <span style="color:var(--accent-green);font-size:var(--fs-xs)" data-state="runs">
      <i class="fas fa-check" style="margin-right:4px" />Runs
      {support.newChatsOnly && <div style={muted}>Applies to new chats</div>}
    </span>
  ) : (
    <span style="color:var(--accent-red);font-size:var(--fs-xs)" data-state="not-run" title={support.reason}>
      <i class="fas fa-xmark" style="margin-right:4px" />Does not run
      {support.reason && <div style="color:var(--text-secondary);margin-top:2px">{support.reason}</div>}
    </span>
  )
}

/** An agent on one engine: offered or not, the tool limit held, the fields it does without. */
export function AgentCell({ support }: { support: AgentEngineSupport | undefined }): JSX.Element {
  if (!support) return <span style={muted}>—</span>
  if (!support.runs)
    return (
      <span style="color:var(--accent-red);font-size:var(--fs-xs)" data-state="not-offered">
        <i class="fas fa-xmark" style="margin-right:4px" />Not offered
        {support.reason && <div style="color:var(--text-secondary);margin-top:2px">{support.reason}</div>}
      </span>
    )
  return (
    <div style="font-size:var(--fs-xs)" data-state={support.notCarried.length ? 'partial' : 'runs'}>
      <span style={support.notCarried.length ? 'color:var(--accent-orange)' : 'color:var(--accent-green)'}>
        <i class={support.notCarried.length ? 'fas fa-circle-half-stroke' : 'fas fa-check'} style="margin-right:4px" />
        {support.notCarried.length ? 'Offered in part' : 'Offered'}
      </span>
      {support.limit?.allow && <div style="color:var(--text-secondary)">Tools: {support.limit.allow.join(', ')}</div>}
      {support.limit && support.limit.deny.length > 0 && (
        <div style="color:var(--text-secondary)">Denied: {support.limit.deny.join(', ')}</div>
      )}
      {support.notCarried.map(field => <div key={field} style={muted}>Without {field}</div>)}
    </div>
  )
}

const MCP_STATE: Record<ExternalMcpServerInfo['status'], { label: string; color: string; icon: string }> = {
  connected: { label: 'Connected', color: 'var(--accent-green)', icon: 'fas fa-check' },
  connecting: { label: 'Starting', color: 'var(--accent-orange)', icon: 'fas fa-spinner fa-spin' },
  disconnected: { label: 'Not started', color: 'var(--text-muted)', icon: 'fas fa-circle' },
  error: { label: 'Failed', color: 'var(--accent-red)', icon: 'fas fa-xmark' },
}

// Its tools are offered from the cache, so nothing is missing (host manager.ts, LAZY_STDIO_MCP).
const ON_DEMAND = { label: 'Starts on first tool call', color: 'var(--text-secondary)', icon: 'fas fa-moon' }

/** A plugin's MCP server on this host: its stage, and the reason when it failed or was refused. */
export function McpCell({ server }: { server: ExternalMcpServerInfo }): JSX.Element {
  const state = server.onDemand ? ON_DEMAND : MCP_STATE[server.status] ?? MCP_STATE.disconnected
  const reason = server.revisionRefusal?.message || server.error || ''
  return (
    <span style={`color:${state.color};font-size:var(--fs-xs)`} data-state={server.onDemand ? 'on-demand' : server.status}>
      <i class={state.icon} style="margin-right:4px" />{state.label}
      {(server.onDemand || server.status === 'connected') && <span style={muted}> · {server.tools?.length ?? 0} tools</span>}
      {reason && <div style="color:var(--text-secondary);margin-top:2px">{reason}</div>}
      {server.warning && <div style="color:var(--accent-yellow);margin-top:2px">{server.warning}</div>}
    </span>
  )
}
