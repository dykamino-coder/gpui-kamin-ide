import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

/**
 * Only chat owns the full transcript. Tools receive a projection, and customize subscribes to neither.
 */
export type WebviewRole = 'chat' | 'tools' | 'customize'
export type ToolsSection = 'plan' | 'todos' | 'agents' | 'console' | 'toolsUsage'

/** The page the listeners serve, and what it shows. */
export interface ListenerPage {
  bridge: KaminBridgeApi
  promptDebounceTimers: { current: Map<string, ReturnType<typeof setTimeout>> }
  panel: 'chat' | 'customize' | ToolsSection
  role: WebviewRole
  /** Whether it shows agents. */
  agentData: boolean
  /** Whether it shows the lists of the transcript (Todos, Plan). */
  lists: boolean
  /** Whether it reads the transcript. */
  history: boolean
}
