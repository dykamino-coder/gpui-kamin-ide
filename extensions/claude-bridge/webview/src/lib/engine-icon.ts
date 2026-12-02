import { isAgentEngine, type AgentEngine } from '../../shared/types'

/** The icon of each agent: the engine-switch dividers in the chat and the
 *  amounts of the cost chip use the same one, so a sum reads as its agent's. */
export const ENGINE_ICON: Record<AgentEngine, string> = {
  claude: 'fas fa-gem',
  codex: 'fas fa-robot',
  antigravity: 'fas fa-rocket',
}

/** The name the chat shows for each agent. */
export const ENGINE_NAME: Record<AgentEngine, string> = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Antigravity' }

/** An unknown or missing engine is Claude's (servers that do not tag it run Claude). */
export function engineIcon(engine: unknown): string {
  return ENGINE_ICON[isAgentEngine(engine) ? engine : 'claude']
}

export function engineName(engine: unknown): string {
  return ENGINE_NAME[isAgentEngine(engine) ? engine : 'claude']
}
