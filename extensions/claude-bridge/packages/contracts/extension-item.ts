// What extends the agents on this host: plugins, skills, agents, commands and
// connectors, as one kind of thing (`extensions:*`). The page, the agent's tools
// and an embedding program all read this list.
import type { AgentEngineId } from './agent-events.js'
import type { ExternalMcpServerConfig, ExternalMcpServerInfo } from './mcp-types.js'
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
  /** A plugin installed from a repository: `update` takes the newest commit of `ref`. */
  repository?: GitPlace & { commit: string }
  enabled: boolean
  /** What a plugin holds. Those of a plugin that is on are items of their own too. */
  contents?: PluginContentCounts
  /** How far a connector is; `on-demand`: its first call starts it. */
  state?: ExternalMcpServerInfo['status'] | 'on-demand'
  /** The names of a connector's tools, once it has told them. */
  tools?: string[]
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

/** Where something lies in Git. A token never belongs here: Git on the host signs in itself. */
export interface GitPlace {
  /** Its https address, without a name or a token in it. */
  git: string
  /** A branch, a tag or a commit; none: the newest commit of the main branch. */
  ref?: string
  /** The folder in the repository. */
  path?: string
}
/** `extensions:progress`: how much of a repository has arrived. `of`: the address of the
 *  install or the id of the update, as this client gave it. Of one folder of a
 *  repository only the end is told: Git does not say how large it is. */
export interface DownloadProgress { of: string; percent: number }

/** What to install for the person. */
export type ExtensionSource =
  /** A plugin of a marketplace this host knows. */
  | { marketplace: string; name: string }
  | { connector: Omit<ExternalMcpServerConfig, 'id' | 'enabled'> }
  /** A plugin or a skill as a folder sent over `extensions:folder`: the id that `begin` gave. */
  | { folder: string }
  /** A plugin or a skill in a Git repository. */
  | GitPlace
  /** One text file. The name of a command can hold folders: `git/undo`. */
  | { skill: ExtensionText }
  | { agent: ExtensionText }
  | { command: ExtensionText }
export interface ExtensionText { name: string; text: string }

export interface ExtensionInstallOptions {
  /** Puts it in place of the person's own with the same id: a skill's whole folder,
   *  the text of an agent or a command, all settings of a connector. Without it the
   *  install rejects with the code `EXTENSION_EXISTS`. A plugin of a marketplace needs
   *  none: what is replaced there is the marketplace's own copy. */
  replace?: boolean
}

/** Whether the server took what changed. The chats get it when they are idle; the
 *  host does not see when. A refusal does not undo the change on the host.
 *  `off`: the person does not send this kind, or no server is set.
 *  `not-needed`: a connector runs on the host, which offers it to the chats itself. */
export interface ExtensionDelivery {
  state: 'accepted' | 'failed' | 'off' | 'not-needed'
  reason?: string
}

export interface ExtensionChange {
  /** How it is after the change; null: it is removed. */
  item: ExtensionItem | null
  server: ExtensionDelivery
  /** The version of the list with the change in it. */
  version: string
  /** An update found nothing newer: the plugin is what its source holds. An older
   *  host leaves it out. */
  unchanged?: true
}

export interface ExtensionAsk {
  /** The folder whose own extensions count; none: the folder the host works in. */
  cwd?: string
}
