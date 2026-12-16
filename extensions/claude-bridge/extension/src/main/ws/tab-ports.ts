import type { BrowserWindow } from '@kaminide/host-compat'
import type { ClientMessage } from '../../shared/mcp-protocol'
import type { AgentEngine } from '../../shared/types'

export interface TabPort {
  send(msg: ClientMessage): boolean
  sessionId(): string | undefined
  engine(): AgentEngine
  window(): BrowserWindow
  tabId(): string
  publishState(): void
}

export interface StartFields {
  startFields(): Record<string, unknown>
}
