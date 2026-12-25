// What extends the agents on this host: plugins, skills, agents, commands and
// connectors, as one kind of thing (`extensions:*`). The page, the agent's tools
// and an embedding program all read this list.
import type { AgentEngineId } from './agent-events.js'
import type { ExternalMcpServerInfo } from './mcp-types.js'
import type { EngineSupport } from './plugin-compatibility.js'
import type { PluginContentCounts } from './plugin-contents.js'

export type ExtensionKind = 'plugin' | 'skill' | 'agent' | 'command' | 'connector'

/** Something it needs before it works, or works in full. `code` stays the same between versions. */
export interface ExtensionProblem {
  code: 'files-missing' | 'hooks-wait' | 'option-missing' | 'dependency' | 'same-name' | 'not-carried' | 'consent' | 'failed' | 'incomplete'
  text: string
  /** What the person can do about it. */
  fix?: string
}

export interface ExtensionItem {
  /** `<kind>/<name>`: the person's own and plugins. A project's starts with
   *  `project/`, and one that came inside a plugin with `plugin/<id>/`. */
  id: string
  kind: ExtensionKind
  name: string
  from: 'user' | 'project' | `plugin:${string}`
  description?: string
  version?: string
  enabled: boolean
  /** What a plugin holds. Those of a plugin that is on are items of their own too. */
  contents?: PluginContentCounts
  /** How far a connector is; `on-demand`: its first call starts it. */
  state?: ExternalMcpServerInfo['status'] | 'on-demand'
  /** Where it runs. An engine that is not here was not checked: `unchecked` says why. */
  engines: Partial<Record<AgentEngineId, EngineSupport>>
  unchecked?: string
  problems: ExtensionProblem[]
}

export interface ExtensionList {
  /** Another one when anything in the list is. */
  version: string
  items: ExtensionItem[]
  /** Kinds that could not be read: what there is of them is not in the list. */
  unreadable: Array<{ kinds: ExtensionKind[]; error: string }>
}

export interface ExtensionAsk {
  /** The folder whose own extensions count; none: the folder the host works in. */
  cwd?: string
}
