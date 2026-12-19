import type { JSX } from 'preact'
import type { PluginCompatibility } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { engineName } from '../../../lib/engine-icon'
import { AgentCell, McpCell, SupportCell } from './compat-cells'
import styles from './Compatibility.module.css'

/** One plugin: its skills, hooks and agents per engine, and its MCP servers on this host. */
export function PluginCompatibilityCard(props: {
  plugin: PluginCompatibility
  engines: string[]
  mcp: ExternalMcpServerInfo[]
}): JSX.Element {
  const { plugin, engines, mcp } = props
  const head = (first: string) => (
    <div class={styles.head} aria-hidden="true">
      <span>{first}</span>
      {engines.map(engine => <span key={engine}>{engineName(engine)}</span>)}
    </div>
  )
  const cell = (engine: string, content: JSX.Element) => (
    <div key={engine} class={styles.cell}>
      <span class={styles.engineLabel}>{engineName(engine)}</span>
      {content}
    </div>
  )
  return (
    <section data-plugin={plugin.id} class={styles.card} style={`--engines:${engines.length}`}>
      <div class={styles.title}>
        <i class="fas fa-puzzle-piece" style="color:var(--accent-primary)" />
        <span class={styles.name}>{plugin.name}</span>
        <span class={styles.version}>{plugin.version ? `v${plugin.version}` : 'no version'}</span>
      </div>

      {plugin.notCarried?.length ? (
        <div class={styles.notCarried}>
          <i class="fas fa-circle-info" /> Not carried to any engine: {plugin.notCarried.join('; ')}
        </div>
      ) : null}

      <div class={styles.heading}>Skills</div>
      <div class={styles.skills}>{plugin.skills.length ? plugin.skills.join(', ') : 'None'}</div>

      <div class={styles.heading}>Hooks</div>
      {plugin.hooks.length === 0 ? (
        <div class={styles.none}>None</div>
      ) : (
        <div role="table" aria-label={`${plugin.name} hooks`}>
          {head('Hook')}
          {plugin.hooks.map((hook, index) => (
            <div key={index} class={styles.row} role="row">
              <div class={styles.subject}>
                {hook.event}{hook.matcher ? ` · ${hook.matcher}` : ''}
                <code class={styles.summary}>{hook.summary}</code>
              </div>
              {engines.map(engine => cell(engine, <SupportCell support={hook.engines[engine as keyof typeof hook.engines]} />))}
            </div>
          ))}
        </div>
      )}

      <div class={styles.heading}>MCP servers</div>
      {mcp.length === 0 ? (
        <div class={styles.none}>None on this host</div>
      ) : (
        mcp.map(server => (
          <div key={server.id} class={styles.row}>
            <div class={styles.subject}>{server.pluginServerName || server.name}</div>
            <div class={styles.mcp}><McpCell server={server} /></div>
          </div>
        ))
      )}

      <div class={styles.heading}>Agents</div>
      {plugin.agents.length === 0 ? (
        <div class={styles.none}>None</div>
      ) : (
        <div role="table" aria-label={`${plugin.name} agents`}>
          {head('Agent')}
          {plugin.agents.map(agent => (
            <div key={agent.name} class={styles.row} role="row">
              <div class={styles.subject}>{agent.name}</div>
              {engines.map(engine => cell(engine, <AgentCell support={agent.engines[engine as keyof typeof agent.engines]} />))}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}