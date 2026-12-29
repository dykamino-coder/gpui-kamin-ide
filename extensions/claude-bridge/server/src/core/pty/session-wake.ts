import type { WebSocket } from 'ws'
import type { SleepingSessionEnd } from '../hooks/sleeping-session-end'
import type { PtySession, SessionConfig } from '../types/pty'
import { engineOrLegacy } from '../engine/engines'
import { engineDriver } from './engine-drivers'
import { flushedPristineTranscript } from './claude-permissions'
import { ConversationAlreadyOwnedError } from './session-conversation-owner'
import { continueFrom } from './session-history-preview'
import { createSession, detachGraceMs, findSessionByConversation } from './session-manager'
import { sessionTranscript, type TranscriptSource } from './transcript-reader'
import { getSessionTitleState } from './session-title'
import { publishSessionTitle } from './session-io'
import { keepSleepWindow } from './sleep-window'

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
> & {
  history?: SessionConfig['history']
  title?: ReturnType<typeof getSessionTitleState>
  /** Opened to be read, never started: its first start is the resume in
   *  `launchConfig`, once this has completed it (hook upload, shown history). */
  unstarted?: () => Promise<void>
  /** Older pages and downloads come from here, not from an engine. */
  transcript: TranscriptSource
}

export function sleepingChat(s: PtySession): SleepingChat {
  keepSleepWindow(s)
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
    transcript: sessionTranscript(s),
  }
}

/** What the woken watcher goes on from. A chat opened to be read shows what its
 *  opening sent; that is in its launch config once `unstarted` completed it. */
export function shownHistory(old: SleepingChat): SessionConfig['history'] {
  return old.unstarted ? old.launchConfig?.history : old.history
}

/** The id the chat's clients share. */
export const conversationName = (
  chat: Pick<SleepingChat, 'conversation' | 'cliConversationId' | 'launchConfig'>,
): string | undefined => chat.conversation?.id ?? chat.cliConversationId ?? chat.launchConfig?.resumeConversationId

/** The running session that goes on with this chat, on any socket. */
export function continuation(old: SleepingChat): PtySession | undefined {
  const launch = old.launchConfig ?? {}
  for (const id of [
    old.conversation?.id,
    old.cliConversationId,
    launch.resumeConversationId,
    launch.pristineClaudeId,
  ]) {
    const live = id && findSessionByConversation(old.tokenId, id)
    if (live) return live
  }
  return undefined
}

/** The client is gone, or the chat could not wake: it ends unless some client
 *  goes on with it within the grace that a running chat gets too. */
export function endUnlessContinued(chat: {
  session: SleepingChat
  done: Promise<void>
  pendingEnd: SleepingSessionEnd
}): void {
  chat.pendingEnd.runUnlessContinued(detachGraceMs(), chat.done, () => !!continuation(chat.session))
}

/** The conversation the chat's stopped session wrote; undefined: it is empty. */
export async function resumableId(old: SleepingChat): Promise<string | undefined> {
  const { cliConversationId: id, settingsDir } = old
  // Engines can name an empty chat before writing its transcript.
  if (
    id &&
    (old.conversation ||
      (await engineDriver(engineOrLegacy(old.engine)).hasNativeConversation?.(settingsDir, id)) !== false)
  )
    return id
  const { pristineClaudeId } = old.launchConfig ?? {}
  return pristineClaudeId && flushedPristineTranscript(settingsDir, pristineClaudeId) ? pristineClaudeId : undefined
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
  const live = continuation(old)
  if (live) return { session: live, reused: true }
  if (old.unstarted) {
    await old.unstarted()
    const resume = { ...launch, cols, rows, carryRegistrations: old }
    return ownedOrCreated(() => createSession(ws, user, old.tokenId, resume, signal))
  }
  const resumeId = await resumableId(old)
  return ownedOrCreated(async () => {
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
    return session
  })
}

async function ownedOrCreated(create: () => Promise<PtySession>): Promise<{ session: PtySession; reused: boolean }> {
  try {
    return { session: await create(), reused: false }
  } catch (error) {
    if (error instanceof ConversationAlreadyOwnedError) return { session: error.session, reused: true }
    throw error
  }
}
