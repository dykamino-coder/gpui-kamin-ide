import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import type { PluginCompatibility } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { engineName } from '../../../lib/engine-icon'
import { AgentCell, McpCell, SupportCell } from './compat-cells'
import { handlerSummary } from '../hooks/hook-approval-display'
import { requestHookApproval, waitingHooks, type PendingApproval } from '../hooks/hook-approval-queue'
import { CatalogIcon } from '../shared/CatalogIcon'
import styles from './Compatibility.module.css'

/** One plugin: its skills, hooks and agents per engine, and its MCP servers on this host. */
export function PluginCompatibilityCard(props: {
  plugin: PluginCompatibility
  engines: string[]
  mcp: ExternalMcpServerInfo[]
  /** This plugin's hooks review, when some of its hooks wait for the user's approval. */
  waiting?: PendingApproval
}): JSX.Element {
  const { plugin, engines, mcp } = props
  const waiting = waitingHooks(props.waiting)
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
        <CatalogIcon name={plugin.name} iconKey={plugin.iconKey} />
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
      {waiting.length > 0 && (
        <div class={styles.awaiting} data-testid="hooks-awaiting">
          <i class="fas fa-hourglass-half" />
          <span>
            {waiting.length === 1 ? '1 hook waits' : `${waiting.length} hooks wait`} for your approval and {waiting.length === 1 ? 'does' : 'do'} not run on any engine until you allow {waiting.length === 1 ? 'it' : 'them'}.
          </span>
          <Button variant="primary" onClick={() => requestHookApproval(plugin.id)}>
            Approve…
          </Button>
        </div>
      )}
      {plugin.hooks.length === 0 && waiting.length === 0 ? (
        <div class={styles.none}>None</div>
      ) : (
        <div role="table" aria-label={`${plugin.name} hooks`}>
          {head('Hook')}
          {waiting.map(hook => (
            <div key={hook.hash} class={styles.row} role="row" data-hook-waiting>
              <div class={styles.subject}>
                {hook.event}{hook.matcher ? ` · ${hook.matcher}` : ''}
                <code class={styles.summary}>{handlerSummary(hook.handler)}</code>
              </div>
              {engines.map(engine => cell(engine, <span class={styles.waitingState} data-state="awaiting-approval"><i class="fas fa-hourglass-half" style="margin-right:4px" />Waiting for your approval</span>))}
            </div>
          ))}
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
            <div class={styles.subject}>
              <CatalogIcon small name={server.pluginServerName || server.name} iconKey={server.iconKey}
                pluginIconKey={server.pluginIconKey} pluginName={plugin.name} />
              {server.pluginServerName || server.name}
            </div>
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
