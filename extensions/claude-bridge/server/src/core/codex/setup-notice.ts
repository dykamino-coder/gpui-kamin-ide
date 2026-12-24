import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { infoLog } from '../logging'

/** A notice about the engine's own setup (its configuration, a deprecation, a warning at thread start
 *  or resume) goes to the server log, not into the chat: the person can do nothing with it there, and
 *  the configuration it is about is Bridge's (config-toml.ts). */
export function setupNotice(event: Extract<AgentEvent, { kind: 'notice' }>): [] {
  infoLog('Codex setup notice', { level: event.level, message: event.message })
  return []
}
