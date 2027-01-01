// Reads a stored chat for a client that stays disconnected from it: its newest page (or what follows the
// client's own copy), its compactions and its cost. No session and no engine starts, nothing is taken from
// another client, and the notice of an interrupted turn stays for the opening that asks for it. The pages
// before it are asked on the same socket (session-ws-segment-handlers.ts).
import { randomUUID } from 'node:crypto'
import { resolveToken } from '../auth/tokens'
import { errorLog } from '../logging'
import { storageFailure } from '../utils/file-state'
import { followCompactLinks, loadCompactLinksFor } from './compact-links'
import { waitForHandover } from './session-conversation-owner'
import { previewHistory } from './session-history-preview'
import { sendToClient } from './session-io'
import { findSessionByConversation } from './session-manager'
import { placeConversation, sessionPlacement } from './session-placement'
import { acquireResumeLock, resumeLockKey } from './session-resume-lock'
import { ResumeNotFoundError } from './session-resume-not-found'
import { startupStep } from './session-startup'
import { sendFrameNow } from './session-wire'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Where the chat is read from. */
interface Stored {
  engine: Parameters<typeof previewHistory>[0]['engine']
  conversation: boolean
  root: string
  file: string | null
  aliases: string[]
}

export async function handleHistoryRead(ctx: SocketContext, msg: SocketMessage<'history:read'>): Promise<void> {
  // A socket with a chat on it shows that chat.
  if (ctx.authenticatedSessionId || ctx.asleep) return
  const operation = ctx.beginStartup('replace_resume')
  let release = () => {}
  try {
    const resolved = await startupStep(operation.signal, 'Authenticating session', () => resolveToken(msg.token))
    if (!ctx.ownsStartup(operation)) return
    if (!resolved) return ctx.sendError(ctx.ws, 'Invalid token', 4001, 'Invalid token')
    const { tokenId } = resolved
    await startupStep(operation.signal, 'Loading conversation links', () => loadCompactLinksFor(msg.conversationId))
    const id = followCompactLinks(msg.conversationId)
    // A start under way moves the same files.
    release = await acquireResumeLock(ctx.resumeLocks, resumeLockKey(tokenId, id), operation.signal)
    await waitForHandover(tokenId, [id], operation.signal)
    const stored = await storedChat(tokenId, id, operation.signal)
    release()
    if (!ctx.ownsStartup(operation)) return
    if (!stored.file) {
      sendToClient(ctx.ws, { type: 'jsonl:status', status: 'searching', replayComplete: true })
      return
    }
    const preview = previewHistory({
      ws: ctx.ws,
      sessionId: randomUUID(),
      engine: stored.engine,
      conversation: stored.conversation,
      settingsDir: stored.root,
      transcript: stored.file,
      history: msg.history,
      index: () => true,
      stillAsleep: () => !ctx.socketGone,
    })
    ctx.openingTranscript = { reader: () => preview.reader, root: stored.root, aliases: stored.aliases }
    ctx.ws.once('close', () => preview.stop())
  } catch (error) {
    if (!ctx.ownsStartup(operation)) return
    if (error instanceof ResumeNotFoundError) return void sendFrameNow(ctx.ws, { type: 'session:resume-not-found' })
    errorLog('Stored chat not read', { error: errorText(error) })
    ctx.sendError(ctx.ws, storageFailure(error) ?? 'The history of this chat could not be read')
  } finally {
    release()
    operation.dispose()
    if (ctx.startup === operation) ctx.startup = undefined
  }
}

async function storedChat(tokenId: string, id: string, signal: AbortSignal): Promise<Stored> {
  // Its engine runs for another client: the files are its own, and stay as they are.
  const live = findSessionByConversation(tokenId, id)
  const file = live?.jsonlWatcher?.getFilePath()
  if (live && file)
    return {
      engine: live.engine,
      conversation: !!live.conversation,
      root: live.conversation?.dir ?? live.settingsDir,
      file,
      aliases: live.conversationAliases ?? [],
    }
  const config = { resumeConversationId: id, noSpawnOnNotFound: true }
  const placement = sessionPlacement('', await placeConversation(tokenId, '', config, signal))
  return {
    engine: placement.engine,
    conversation: placement.conversation,
    root: placement.settingsDir ?? '',
    file: placement.transcript,
    aliases: [id],
  }
}
