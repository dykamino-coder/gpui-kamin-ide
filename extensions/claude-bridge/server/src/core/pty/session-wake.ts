import type { WebSocket } from 'ws'
import type { PtySession, SessionConfig } from '../types/pty'
import { engineOrLegacy } from '../engine/engines'
import { engineDriver } from './engine-drivers'
import { flushedPristineTranscript } from './claude-permissions'
import { ConversationAlreadyOwnedError } from './session-conversation-owner'
import { continueFrom } from './session-history-preview'
import { createSession, findSessionByConversation } from './session-manager'
import { getSessionTitleState } from './session-title'
import { publishSessionTitle } from './session-io'

/** Enough to respawn a sleeping chat without retaining its stopped session. */
export type SleepingChat = Pick<
  PtySession,
  | 'id'
  | 'tokenId'
  | 'cliConversationId'
  | 'settingsDir'
  | 'engine'
  | 'effort'
  | 'model'
  | 'streamProtocol'
  | 'host'
  | 'bearerHash'
  | 'conversation'
  | 'launchConfig'
  | 'registeredTools'
  | 'registeredResources'
  | 'registeredResourceTemplates'
  | 'registeredPrompts'
> & { history?: SessionConfig['history']; title?: ReturnType<typeof getSessionTitleState> }

export function sleepingChat(s: PtySession): SleepingChat {
  return {
    id: s.id,
    tokenId: s.tokenId,
    cliConversationId: s.cliConversationId,
    settingsDir: s.settingsDir,
    engine: s.engine,
    effort: s.effort,
    model: s.model,
    streamProtocol: s.streamProtocol,
    host: s.host,
    bearerHash: s.bearerHash,
    conversation: s.conversation,
    launchConfig: s.launchConfig,
    registeredTools: s.registeredTools,
    registeredResources: s.registeredResources,
    registeredResourceTemplates: s.registeredResourceTemplates,
    registeredPrompts: s.registeredPrompts,
    history: continueFrom(s.jsonlWatcher?.historyEnd?.()), // the woken chat goes on from what the client shows
    title: getSessionTitleState(s),
  }
}

/** A wake races with resumes on other sockets just as two cold resumes do.
 * Reuse the owner found before admission or published while admission waits. */
export async function wakeConversationSession(
  ws: WebSocket,
  user: string,
  old: SleepingChat,
  cols: number,
  rows: number,
  signal?: AbortSignal,
): Promise<{ session: PtySession; reused: boolean }> {
  const launch = old.launchConfig ?? {}
  for (const id of [
    old.conversation?.id,
    old.cliConversationId,
    launch.resumeConversationId,
    launch.pristineClaudeId,
  ]) {
    const live = id && findSessionByConversation(old.tokenId, id)
    if (live) return { session: live, reused: true }
  }
  // Engines can name an empty chat before writing its transcript.
  const nativeId =
    old.cliConversationId &&
    (old.conversation ||
      engineDriver(engineOrLegacy(old.engine)).hasNativeConversation?.(old.settingsDir, old.cliConversationId) !==
        false)
      ? old.cliConversationId
      : undefined
  const resumeId =
    nativeId ??
    (launch.pristineClaudeId && flushedPristineTranscript(old.settingsDir, launch.pristineClaudeId)
      ? launch.pristineClaudeId
      : undefined)
  try {
    const session = await createSession(
      ws,
      user,
      old.tokenId,
      {
        ...launch,
        cols,
        rows,
        effort: old.effort || undefined,
        model: old.model || undefined,
        protocolVersion: old.streamProtocol ?? 0,
        host: old.host,
        bearerHash: old.bearerHash,
        carryRegistrations: old,
        history: old.history,
        noSpawnOnNotFound: launch.claudePermissionMode && resumeId ? true : undefined,
        segmentStart: undefined,
        deferTranscript: undefined,
        resumeConversationId: resumeId,
        reuseSettingsDir: old.cliConversationId || launch.pristineClaudeId ? old.settingsDir : undefined,
        conversation: old.conversation,
      },
      signal,
    )
    // The cursor skips previously delivered title rows; the bounded cache may
    // also have evicted this chat, or its CLI may not have named it yet.
    if (old.title) publishSessionTitle(session, old.title.title, old.title.source)
    return { session, reused: false }
  } catch (error) {
    if (error instanceof ConversationAlreadyOwnedError) return { session: error.session, reused: true }
    throw error
  }
}
