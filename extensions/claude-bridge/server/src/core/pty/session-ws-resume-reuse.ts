import { lifecycleLog } from '../logging/lifecycle'
import type { PtySession } from '../types/pty'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { attachLiveSession } from './session-ws-live'

/** Both a live lookup and a concurrent cold opener bind the same owner. */
export function reuseResumedSession(
  ctx: SocketContext,
  msg: SocketMessage<'session:resume'>,
  resolved: { tokenId: string; userName: string },
  live: PtySession,
): void {
  lifecycleLog('resume_reuse', { sessionId: live.id, resumeConversationId: msg.conversationId })
  ctx.authenticatedSessionId = live.id
  ctx.authenticatedUser = resolved.userName
  ctx.authenticatedTokenId = resolved.tokenId
  attachLiveSession({ ...ctx.liveAttach, live, msg, tokenId: resolved.tokenId })
}
