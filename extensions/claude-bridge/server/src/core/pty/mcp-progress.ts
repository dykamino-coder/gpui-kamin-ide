import { componentAuthorization } from './component-authorization'
import { fileCaller } from './file-caller'
import type { PendingMcpCall } from '../types/mcp'

/** Only the HTTP request knows the caller's token. Coalesce real advances
 * into the existing SSE heartbeat and leave a stalled call idle. */
export function mcpProgress(token: unknown) {
  if (typeof token !== 'string' && (typeof token !== 'number' || !Number.isFinite(token))) return
  let latest = 0
  let sent = 0
  return {
    update(step: number) {
      if (Number.isSafeInteger(step) && step > latest) latest = step
    },
    take() {
      if (latest === sent) return
      sent = latest
      return { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: sent } }
    },
  }
}

export function mcpCallFrame(
  requestId: string,
  { toolName, input, onProgress }: Pick<PendingMcpCall, 'toolName' | 'input' | 'onProgress'>,
) {
  return {
    type: 'mcp:call' as const,
    requestId,
    toolName,
    input,
    ...(componentAuthorization.has(input) && { authorizeComponent: true }),
    ...(fileCaller(input) && { fileOwner: fileCaller(input) }),
    ...(onProgress && { progress: true }),
    ...(toolName === 'ListWorkspaceSkills' && { serverSkillCatalog: true }),
  }
}
