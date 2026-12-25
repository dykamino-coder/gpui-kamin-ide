// Where an extension runs, from the server's compatibility report. The server
// reports on the hooks and agents of plugins; about the rest it says nothing yet.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ExtensionItem } from '@kamin/bridge-contracts/extension-item'
import type { CompatibilityReport, EngineSupport, PluginCompatibility } from '@kamin/bridge-contracts/plugin-compatibility'

export interface ServerReport {
  report: CompatibilityReport | null
  error: string | null
}
type Checked = Pick<ExtensionItem, 'engines' | 'unchecked'>

const unchecked = (why: string): Checked => ({ engines: {}, unchecked: why })
export const notReported = (): Checked => unchecked('The server does not report on this kind of extension yet.')

/** The plugin in the report, or why it is not there. */
export function reportedPlugin({ report, error }: ServerReport, id: string, enabled: boolean): PluginCompatibility | string {
  if (!enabled) return 'It is off.'
  if (!report) return error ?? 'The server has not answered.'
  return report.plugins.find((plugin) => plugin.id === id) ?? 'The server does not have this plugin yet.'
}

/** A plugin runs on an engine unless all it has is hooks and agents that do not;
 *  `others`: how much else it holds. The reason names the parts that do not run. */
export function pluginEngines(plugin: PluginCompatibility | string, engines: readonly AgentEngineId[], others: number): Checked {
  if (typeof plugin === 'string') return unchecked(plugin)
  const parts = [
    ...plugin.hooks.map((hook) => ({ name: `${hook.event} hook`, on: hook.engines })),
    ...plugin.agents.map((agent) => ({ name: `agent ${agent.name}`, on: agent.engines })),
  ]
  if (!parts.length) return notReported()
  const support = engines.map((engine): [string, EngineSupport] => {
    const stopped = parts.filter((part) => part.on[engine]?.runs === false)
    const reasons = new Set(stopped.map((part) => `${part.name}: ${part.on[engine]?.reason ?? 'does not run'}`))
    return [engine, {
      runs: others > 0 || stopped.length < parts.length,
      ...(reasons.size ? { reason: [...reasons].join('; ') } : {}),
    }]
  })
  return { engines: Object.fromEntries(support) }
}

/** An agent of a plugin; an engine that takes it without some of its fields says which. */
export function agentEngines(plugin: PluginCompatibility | string, name: string): Checked {
  if (typeof plugin === 'string') return unchecked(plugin)
  const agent = plugin.agents.find((one) => one.name === `${plugin.name}:${name}`)
  if (!agent) return unchecked('The server does not report on this agent.')
  const support = Object.entries(agent.engines).map(([engine, { runs, reason, notCarried }]): [string, EngineSupport] => {
    const why = reason ?? (notCarried.length ? `Without ${notCarried.join(', ')}` : undefined)
    return [engine, { runs, ...(why ? { reason: why } : {}) }]
  })
  return { engines: Object.fromEntries(support) }
}
