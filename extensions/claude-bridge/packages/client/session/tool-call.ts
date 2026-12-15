// A client tool call (`mcp:call`) answered by the shell, or denied without a handler.
import type { ServerFrame } from '../transport/frames.js'
import { describe } from './util.js'

export async function answerToolCall(
  call: ServerFrame,
  handler: ((call: ServerFrame) => Promise<unknown>) | undefined,
  send: (frame: { type: string; [field: string]: unknown }) => void,
): Promise<void> {
  const owner = call.taskOwner ? { taskOwner: call.taskOwner, sessionId: call.sessionId } : {}
  try {
    if (!handler) throw new Error('This client executes no tools')
    const result = await handler(call)
    send({ type: 'mcp:response', requestId: call.requestId, ...owner, result })
  } catch (error) {
    send({ type: 'mcp:denied', requestId: call.requestId, ...owner, reason: describe(error) })
  }
}
