import type { ExternalMcpServerConfig } from '../../shared/types'
import type { McpServerState } from './transports/context'

/** The state of a connector that has not been connected yet. */
export function newServerState(config: ExternalMcpServerConfig): McpServerState {
  return {
    config,
    status: 'disconnected',
    tools: [],
    toolSchemas: new Map(),
    resources: [],
    resourceTemplates: [],
    prompts: [],
    capabilities: {},
    pendingRequests: new Map(),
    nextRequestId: 1,
    inputBuffer: '',
    testLog: [],
  }
}
