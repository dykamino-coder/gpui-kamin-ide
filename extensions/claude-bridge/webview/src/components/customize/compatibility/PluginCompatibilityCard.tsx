import type { JSX } from 'preact'
import type { PluginCompatibility } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { engineName } from '../../../lib/engine-icon'
import { AgentCell, McpCell, SupportCell } from './compat-cells'

const th = 'text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:500;font-size:var(--fs-xs)'
const td = 'padding:4px 8px;vertical-align:top;border-top:1px solid var(--bg-surface)'
const heading = 'margin:10px 0 4px;color:var(--text-primary);font-size:var(--fs-sm);font-weight:600'

/** One plugin: its skills, hooks and agents per engine, and its MCP servers on this host. */
export function PluginCompatibilityCard(props: {
  plugin: PluginCompatibility
  engines: string[]
  mcp: ExternalMcpServerInfo[]
}): JSX.Element {
  const { plugin, engines, mcp } = props
  const head = (first: string) => (
    <tr>
      <th style={th}>{first}</th>
      {engines.map(engine => <th key={engine} style={th}>{engineName(engine)}</th>)}
    </tr>
  )
  return (
    <section
      data-plugin={plugin.id}
      style="padding:10px 14px;background:var(--bg-mantle);border:1px solid var(--bg-surface);border-radius:var(--radius-sm)"
    >
      <div style="display:flex;align-items:baseline;gap:8px">
        <i class="fas fa-puzzle-piece" style="color:var(--accent-primary)" />
        <span style="color:var(--text-primary);font-weight:600">{plugin.name}</span>
        <span style="color:var(--text-muted);font-size:var(--fs-xs)">{plugin.version ? `v${plugin.version}` : 'no version'}</span>
      </div>

      <div style={heading}>Skills</div>
      <div style="color:var(--text-secondary);font-size:var(--fs-xs)">
        {plugin.skills.length ? plugin.skills.join(', ') : 'None'}
      </div>

      <div style={heading}>Hooks</div>
      {plugin.hooks.length === 0 ? (
        <div style="color:var(--text-muted);font-size:var(--fs-xs)">None</div>
      ) : (
        <table style="width:100%;border-collapse:collapse">
          <thead>{head('Hook')}</thead>
          <tbody>
            {plugin.hooks.map((hook, index) => (
              <tr key={index}>
                <td style={td}>
                  <div style="color:var(--text-primary);font-size:var(--fs-xs)">
                    {hook.event}{hook.matcher ? ` · ${hook.matcher}` : ''}
                  </div>
                  <code style="color:var(--text-muted);font-size:var(--fs-xs)">{hook.summary}</code>
                </td>
                {engines.map(engine => (
                  <td key={engine} style={td}><SupportCell support={hook.engines[engine as keyof typeof hook.engines]} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div style={heading}>MCP servers</div>
      {mcp.length === 0 ? (
        <div style="color:var(--text-muted);font-size:var(--fs-xs)">None on this host</div>
      ) : (
        <table style="width:100%;border-collapse:collapse">
          <tbody>
            {mcp.map(server => (
              <tr key={server.id}>
                <td style={td}><span style="color:var(--text-primary);font-size:var(--fs-xs)">{server.pluginServerName || server.name}</span></td>
                <td style={td}><McpCell server={server} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div style={heading}>Agents</div>
      {plugin.agents.length === 0 ? (
        <div style="color:var(--text-muted);font-size:var(--fs-xs)">None</div>
      ) : (
        <table style="width:100%;border-collapse:collapse">
          <thead>{head('Agent')}</thead>
          <tbody>
            {plugin.agents.map(agent => (
              <tr key={agent.name}>
                <td style={td}><span style="color:var(--text-primary);font-size:var(--fs-xs)">{agent.name}</span></td>
                {engines.map(engine => (
                  <td key={engine} style={td}><AgentCell support={agent.engines[engine as keyof typeof agent.engines]} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
