// Server-to-client frames of every transport. A 2025-03-26 peer may send a
// JSON-RPC batch (an array); each member is dispatched on its own and each
// request is answered on its own.
import { handleServerMessage, type MessageHandlerCtx } from './server-message-handlers'

export type { MessageHandlerCtx }

/** The JSON-RPC messages of one received frame. */
export function mcpFrames(parsed: unknown): any[] {
  return (Array.isArray(parsed) ? parsed : [parsed]).filter((m) => !!m && typeof m === 'object' && !Array.isArray(m))
}

export function handleServerFrame(
  ctx: MessageHandlerCtx,
  serverId: string,
  frame: unknown,
  sendResponse: (response: Record<string, unknown>) => void,
  signal?: AbortSignal,
  tabId?: string | null,
): void {
  for (const message of mcpFrames(frame)) handleServerMessage(ctx, serverId, message, sendResponse, signal, tabId)
}