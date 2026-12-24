// What each synced plugin gives each engine (`GET /api/sync/:tokenId/compatibility`,
// page channel `plugins:compatibility`). The server answers from the account's
// synced snapshot, without a chat. A plugin's MCP servers run on the client
// host, so the host joins their live state and the hooks that wait for approval.
import type { AgentEngineId } from './agent-events.js'
import type { HooksApi } from './api-hooks.js'
import type { EngineCliStatus } from './dashboard-engines.js'
import type { ExternalMcpServerInfo } from './types.js'

/** Whether something runs on one engine, and why not when it does not. */
export interface EngineSupport {
  runs: boolean
  reason?: string
  /** A hook the engine reads only when a chat starts: approving or changing it reaches new chats. */
  newChatsOnly?: boolean
}

export interface PluginHookCompatibility {
  event: string
  matcher?: string
  /** The handler as the user wrote it: its command, URL or prompt, shortened. */
  summary: string
  engines: Partial<Record<AgentEngineId, EngineSupport>>
}

export interface AgentEngineSupport extends EngineSupport {
  /** Frontmatter fields the engine does not carry, each with its reason. */
  notCarried: string[]
  /** The tool limit the engine or Bridge holds for it. */
  limit?: { allow?: string[]; deny: string[] }
}

export interface PluginAgentCompatibility {
  name: string
  engines: Partial<Record<AgentEngineId, AgentEngineSupport>>
}

export interface PluginCompatibility {
  id: string
  name: string
  version?: string
  /** Manifest fields Bridge does not carry to any engine, each with the reason. */
  notCarried?: string[]
  skills: string[]
  hooks: PluginHookCompatibility[]
  agents: PluginAgentCompatibility[]
}

export interface CompatibilityReport {
  /** Whose plugins these are. A project's synced plugins replace the user's for a
   *  chat in that folder, as here; `user` with a `cwd` means the folder has none. */
  scope: { kind: 'project' | 'user'; cwd?: string }
  plugins: PluginCompatibility[]
  versions: {
    server: string
    engines: Partial<Record<AgentEngineId, EngineCliStatus>>
  }
}

/** All the page shows, of one moment: a part from another would show a plugin as it never was. */
export interface CompatibilityState {
  report: CompatibilityReport | null
  /** Plugins whose hooks wait for the user's approval on this host: the server never sees them. */
  waiting: Awaited<ReturnType<HooksApi['hooksListPendingPluginApprovals']>>
  /** The host's MCP servers that a plugin declared. */
  mcp: ExternalMcpServerInfo[]
  error: string | null
}

export interface CompatibilityAsk {
  /** The chat folder whose project plugins count; none reads the user's. */
  cwd?: string
  /** What the page shows now. */
  version?: string
  /** `ready`: what the host has, at once. `settled`: waits for a read the host
   *  needs first. `again`: reads anew before the answer. */
  read: 'ready' | 'settled' | 'again'
}

/** `reading`: the host has nothing current yet; ask `settled` for it. */
export type CompatibilityAnswer = { reading: true } | { version: string; unchanged: true } | { version: string; state: CompatibilityState }
