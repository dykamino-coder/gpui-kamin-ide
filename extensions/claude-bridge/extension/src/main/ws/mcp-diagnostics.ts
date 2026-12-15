import type { ClientTiming } from '../../../../server/src/shared/mcp-timing'

export function callTiming(
  receivedAt: number, toolStartedAt: number, toolEndedAt: number, sentAt: number,
  permissionWaitMs = 0, taskHookMs?: number,
): ClientTiming {
  const ms = (n: number): number => Math.max(0, Math.round(n * 10) / 10)
  return {
    queuedMs: ms(toolStartedAt - receivedAt),
    ...(permissionWaitMs > 0 ? { permissionWaitMs: ms(permissionWaitMs) } : {}),
    toolMs: ms(toolEndedAt - toolStartedAt),
    ...(taskHookMs !== undefined ? { taskHookMs: ms(taskHookMs) } : {}),
    totalMs: ms(sentAt - receivedAt),
  }
}

// Opt-in correlation metadata only: never accept tool arguments or output.
type Metadata = {
  requestId?: string; sessionId?: string; toolName?: string
  bytes?: number; queuedBytes?: number; queuedCount?: number; durationMs?: number
}

export function mcpDiagnostic(phase: string, metadata: Metadata): void {
  if (process.env.KAMIN_BRIDGE_MCP_DIAGNOSTICS !== '1') return
  console.info('[bridge:mcp]', JSON.stringify({ timestamp: Date.now(), phase, ...metadata }))
}
