// Moving a chat to another engine: what is held for the whole switch, and what
// is given back when it is over or abandoned.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { copyBounded } from '../utils/bounded-copy'
import type { WebSocket as WS } from 'ws'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { debugLog, warnLog } from '../logging'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { type ConversationRef, unifiedLogPath } from '../conversation/conversation-ref'
import {
  activeSegment,
  loadManifest,
  UnreadableManifestError,
  type ConversationManifest,
} from '../conversation/manifest'
import { UnifiedLog } from '../conversation/unified-log'
import { holdConversationSync } from './conversation-sync'
import { engineDriver } from './engine-drivers'
import { runEngineSwitch, type EngineSwitchResult } from './engine-switch-run'
import { withConversationHandover } from './session-conversation-owner'
import { holdConversationIdentity } from './session-conversation-identity'
import { sessions } from './session-registry'
import { SESSIONS_BASE, sanitizeDirName } from './session-settings'
import { runningSource, type SwitchSource } from './switch-source'

/** Where the chat goes, and for which client. */
export interface SwitchRequest {
  target: { engine: AgentEngineId; model: string | null }
  ws: WS
  userName: string
  tokenId: string
  /** The turn the client shows, for the words the leaving engine did not record. */
  shownTurn?: unknown
  /** The client keeps the chat it shows across the switch. */
  keepHistory: boolean
}

/**
 * Continue the chat's conversation on the other engine, in the same chat
 * (conversation/manifest.ts). The joining engine starts first, beside the
 * leaving one; only once it runs does the conversation move to it (marker,
 * manifest, client reset) and the leaving engine stop. A start that fails
 * changes nothing: the leaving engine keeps the chat. An empty chat simply
 * restarts on the other engine.
 */
export async function switchSessionEngine(
  sessionId: string,
  target: { engine: AgentEngineId; model: string | null },
  ws: WS,
  userName: string,
  tokenId: string,
  shownTurn?: unknown,
  keepHistory = false,
): Promise<EngineSwitchResult> {
  const old = sessions.get(sessionId)
  if (!old) throw new Error('Session not found')
  const { engine } = old
  if (!engine) throw new Error('Session has no engine')
  if (engineDriver(engine).navigationBusy?.(old))
    throw new Error('History navigation must be reconciled before switching engines')
  const known = old.conversation ? loadManifest(old.conversation.dir) : null
  if (old.conversation && !known) throw new UnreadableManifestError()
  const request = { target, ws, userName, tokenId, shownTurn, keepHistory }
  return moveChat(request, holdConversationIdentity(old), known, () => ({
    known,
    source: runningSource(Object.assign(old, { engine })),
  }))
}

/** An engine that has not named the conversation yet has the one it was started with. */
function resumedId({ settingsDir, launchConfig }: SwitchSource['chat']): string | null {
  const nativeId = launchConfig?.resumeConversationId ?? null
  const file = nativeTranscriptPath({ settingsDir, nativeId })
  return file && fs.existsSync(file) ? nativeId : null
}

interface Opened {
  source: SwitchSource
  /** The chat's list of engines; null: it has had one. */
  known: ConversationManifest | null
}

/** One switch, `identity` held (before any await: no engine's identity is published, a concurrent
 *  switch stops there); `open` reads its source once nothing else can move the chat. */
export async function moveChat(
  request: SwitchRequest,
  identity: ReturnType<typeof holdConversationIdentity>,
  conversation: ConversationRef | null,
  open: () => Opened | Promise<Opened>,
): Promise<EngineSwitchResult> {
  const t0 = performance.now()
  const { target, tokenId, shownTurn } = request
  // Until the switch commits, the background sync stays off this conversation.
  const releaseSync = conversation ? holdConversationSync({ id: conversation.id, dir: conversation.dir }) : () => {}
  let source: SwitchSource | undefined
  let stagedDir: string | undefined
  try {
    const opening = open()
    const { known, source: from } = opening instanceof Promise ? await opening : opening
    source = from
    const { chat } = from
    debugLog('Switching engine', { sessionId: chat.id, from: chat.engine, to: target.engine, model: target.model })
    from.flush()
    const nativeId = known ? activeSegment(known).nativeId : (chat.cliConversationId ?? resumedId(chat))
    const native = nativeTranscriptPath({ settingsDir: chat.settingsDir, nativeId })
    const settle = async (interrupt: boolean) => {
      const stopped = await from.settleTurn(native, shownTurn, interrupt)
      if (stopped.timedOut)
        warnLog('Engine switch: native turn end timed out', { sessionId: chat.id, engine: chat.engine })
      // Flush only after the native writer has had its interruption grace period.
      from.flush()
      let transcript: { file: string; nativeEnd: number } | undefined
      if (!interrupt && stopped.entries.length && known) {
        ;(await UnifiedLog.ready(unifiedLogPath(known))).append(stopped.entries)
      } else if (!interrupt && stopped.entries.length && native) {
        // The leaving CLI still writes its native file: stage missing text until the switch commits.
        stagedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-switch-'))
        const file = path.join(stagedDir, 'interrupted.jsonl')
        const nativeEnd = fs.existsSync(native) ? await copyBounded(native, file) : 0
        if (!nativeEnd) fs.writeFileSync(file, '')
        ;(await UnifiedLog.ready(file)).append(stopped.entries)
        transcript = { file, nativeEnd }
      }
      return transcript
    }
    const folderSuffix = chat.cwd ? '-' + sanitizeDirName(chat.cwd) : ''
    return await withConversationHandover(chat, () =>
      runEngineSwitch({
        ...request,
        source: from,
        known,
        nativeId,
        sessionsDir: path.join(SESSIONS_BASE, tokenId + folderSuffix),
        t0,
        settle,
        identity,
      }),
    )
  } finally {
    identity.finish(null)
    if (stagedDir) UnifiedLog.removeDirectory(stagedDir)
    releaseSync()
    source?.close()
  }
}
