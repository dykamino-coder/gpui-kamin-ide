import type { PtySession } from '../types/pty'
import { shownHistory, type SleepingChat } from './session-wake'
import { attachLiveSession, type LiveAttach } from './session-ws-live'
import { codexBinding } from './codex-bindings'
import { sendFrameNow } from './session-wire'
import { endSleepWindow } from './sleep-window'

export function bindWokenSession(
  binding: Omit<LiveAttach, 'live' | 'tokenId' | 'msg'>,
  fresh: PtySession,
  old: SleepingChat,
  reused: boolean,
): void {
  endSleepWindow(old)
  // The watcher sends only what follows this place, so the client has to keep
  // the records it shows: a client without a copy on disk lost the chat here.
  const history = shownHistory(old)
  const kept = history?.cursor ? { historyKept: true as const } : {}
  if (reused) {
    attachLiveSession({
      ...binding,
      live: fresh,
      tokenId: old.tokenId,
      msg: {
        type: 'session:resume',
        token: '',
        conversationId: old.conversation?.id ?? old.cliConversationId ?? fresh.id,
        protocolVersion: old.streamProtocol ?? 0,
        host: old.host,
        history,
        externalTools: old.registeredTools,
        basePrompt: old.launchConfig?.basePrompt,
        workspacePermission: old.launchConfig?.workspacePermission,
        hookSyncFailed: old.launchConfig?.hookSyncFailed,
        codexHookProtocol: old.launchConfig?.codexHookProtocol,
      },
      created: { type: 'session:restarted', ...kept },
    })
  } else {
    fresh.streamProtocol = old.streamProtocol ?? 0
    binding.sockets.set(fresh.id, binding.ws)
    if (!binding.tokenSockets.has(old.tokenId)) binding.tokenSockets.set(old.tokenId, new Set())
    binding.tokenSockets.get(old.tokenId)!.add(binding.ws)
    sendFrameNow(binding.ws, {
      type: 'session:restarted',
      sessionId: fresh.id,
      engine: fresh.engine ?? 'claude',
      ...kept,
      mcpTaskOwner: fresh.mcpEndpoint?.id,
      codexCollaboration: codexBinding(fresh)?.agent.collaboration,
      effort: fresh.effort,
      model: fresh.model,
    })
  }
}
