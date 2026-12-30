// A chat opened only to be read (`startAsleep`): its history is shown as any
// opening shows it, and the chat is left asleep, in the state idle hibernation
// leaves it in. No session and no engine exist until the first act in it, which
// wakes it the way it wakes any sleeping chat (session-ws.ts).
import { randomUUID } from 'node:crypto'
import type { SessionConfig } from '../types/pty'
import { engineDriver } from './engine-drivers'
import type { ResumeSettings } from './engine-settings'
import { sendToClient } from './session-io'
import type { SessionPlacement } from './session-opening'
import { placeConversation, sessionPlacement } from './session-placement'
import type { SleepingChat } from './session-wake'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage, SocketStartup } from './session-ws-context'
import { configPendingOpening } from './session-ws-opening'
import type { TranscriptSource } from './transcript-reader'

/** A chat the client sees and no engine runs: all that its start, or its move to another engine, needs. */
export function unstartedChat(o: {
  tokenId: string
  placement: SessionPlacement
  config: SessionConfig
  nativeId: string | undefined
  settings?: ResumeSettings
  /** Completes `config`: the client's hook upload, the history it shows. */
  ready: () => Promise<void>
  transcript: TranscriptSource
}): SleepingChat {
  const { placement, config } = o
  const { settingsDir = '', conversationId } = placement
  let readied: Promise<void> | undefined
  return {
    id: placement.sessionId,
    tokenId: o.tokenId,
    cliConversationId: o.nativeId ?? null,
    settingsDir,
    engine: placement.engine,
    effort: o.settings?.effort ?? null,
    model: o.settings?.model ?? null,
    streamProtocol: config.protocolVersion,
    host: config.host,
    bearerHash: config.bearerHash,
    conversation: placement.conversation && conversationId ? { id: conversationId, dir: settingsDir } : undefined,
    launchConfig: config,
    registeredTools: config.carryRegistrations?.registeredTools ?? [],
    registeredResources: [],
    registeredResourceTemplates: [],
    registeredPrompts: [],
    // The upload is told once; a start that failed after it is followed by another.
    unstarted: () =>
      (readied ??= o.ready().catch((error: unknown) => {
        readied = undefined
        throw error
      })),
    transcript: o.transcript,
  }
}

/** The chat rests on this socket until the first act in it. `show` sends what the client sees of it. */
export function leaveAsleep(
  ctx: SocketContext,
  chat: SleepingChat,
  userName: string,
  show: () => void = () => {},
): void {
  ctx.authenticatedUser = userName
  ctx.authenticatedTokenId = chat.tokenId
  ctx.fallAsleep(chat, show)
}

export async function openAsleep(
  ctx: SocketContext,
  msg: SocketMessage<'session:resume'>,
  config: SessionConfig,
  requestedId: string,
  resolved: { userName: string; tokenId: string },
  operation: SocketStartup,
): Promise<void> {
  const sessionId = randomUUID()
  const placed = await placeConversation(resolved.tokenId, sessionId, config, operation.signal)
  if (!ctx.ownsStartup(operation)) return
  const { manifest, current } = placed
  const placement = sessionPlacement(sessionId, placed)
  const aliases = [requestedId, placed.resumeId, manifest?.id].filter((id) => id !== undefined)
  const nativeId = manifest ? current?.nativeId : placed.resumeId
  // No engine runs to report them, so the chat says what its next start goes on with.
  const own = nativeId
    ? engineDriver(placed.engine).resumeSettings?.(current?.settingsDir ?? placed.settingsDir, nativeId)
    : undefined
  const settings = { model: config.model ?? own?.model, effort: config.effort ?? own?.effort }
  const opening = configPendingOpening({
    ws: ctx.ws,
    tokenId: resolved.tokenId,
    requestedId,
    config,
    asleep: settings,
    stillAsleep: () => ctx.asleep?.session.id === sessionId,
    configReady: msg.configPending === true ? () => ctx.configMailbox.next() : undefined,
  })
  // Before session:created goes out: the client may answer it with a message at once.
  leaveAsleep(
    ctx,
    unstartedChat({
      tokenId: resolved.tokenId,
      placement,
      config,
      nativeId: nativeId ?? undefined,
      settings,
      ready: () => opening.ready(),
      transcript: { reader: () => opening.reader(), root: placement.settingsDir, aliases },
    }),
    resolved.userName,
    () => opening.placed(placement),
  )
  ctx.openingAgent.begin(placement, (frame) => sendToClient(ctx.ws, frame))
  const usage = engineDriver(placed.engine).sleepingUsage?.(settings)
  if (usage) sendToClient(ctx.ws, { type: 'session:usage', sessionId, usage })
  void sendAgentPreferences(ctx.ws, resolved.tokenId)
}
