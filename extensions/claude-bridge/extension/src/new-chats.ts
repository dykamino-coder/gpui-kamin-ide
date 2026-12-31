// The agent a new chat starts with, and new chats on a chosen agent.
import * as kaminide from 'kaminide'
import type { KaminSession } from 'kaminide'
import { isAgentEngine } from '@kamin/bridge-host/shared/types'
import { agentForNewChat, readBridgeMeta, type AgentChoice, type BridgeMeta } from './agent-session'
import type { BridgeHost } from './bridge-host'

export class NewChats {
  /** Held in memory because the host may activate the new session before its
   *  metadata is written. */
  private pending: AgentChoice | null = null

  constructor(private readonly host: () => BridgeHost) {}

  /** The agent of a session without a conversation; nothing for one that has it. */
  choice(s: KaminSession): Partial<AgentChoice> {
    const meta = readBridgeMeta(s.metadata)
    if (meta?.conversationId) return {}
    const draft = isAgentEngine(s.metadata?.bridgeEngine) ? { engine: s.metadata.bridgeEngine } : meta
    const choice = agentForNewChat(draft, this.pending, this.host().getConfigStore().getDefaultEngine())
    if (!draft?.engine) this.pending = null
    return choice
  }

  /** "Open a GPT chat" (or back to Claude) from the model selector: a new
   *  KaminIDE session in the active project whose chat starts on that engine. */
  async open(engine: unknown, model: unknown): Promise<void> {
    // Any engine the server's registry describes, not a list fixed in this build.
    if (!isAgentEngine(engine) || !this.host().getTabManager().hooks.engines.some((info) => info.id === engine)) return
    const choice: AgentChoice = { engine, ...(typeof model === 'string' && model ? { model } : {}) }
    this.pending = choice
    try {
      const projectId = kaminide.sessions.active?.projectId
      const session = await kaminide.sessions.createSession(projectId ? { projectId } : {})
      const meta: BridgeMeta = { conversationId: null, cwd: null, ...choice }
      await kaminide.sessions.updateSession(session.id, { metadata: { bridge: meta } })
      kaminide.sessions.setActiveSession(session.id)
    } finally {
      this.pending = null
    }
  }
}