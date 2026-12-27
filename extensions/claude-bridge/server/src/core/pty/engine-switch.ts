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
import { unifiedLogPath } from '../conversation/conversation-ref'
import { activeSegment, loadManifest, UnreadableManifestError } from '../conversation/manifest'
import { UnifiedLog } from '../conversation/unified-log'
import { abandonHookSummary, holdHookSummary } from '../hooks/hook-notices'
import { keepSessionHooks, rememberSessionHooks } from '../hooks/session-end'
import { holdConversationSync } from './conversation-sync'
import { engineDriver } from './engine-drivers'
import { runEngineSwitch, type EngineSwitchResult } from './engine-switch-run'
import { holdConversationIdentity } from './session-conversation-identity'
import { sessions } from './session-registry'
import { isRetiring } from './session-retire'
import { SESSIONS_BASE, sanitizeDirName } from './session-settings'
import { settleSwitchTurn } from './switch-turn'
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
  const t0 = performance.now()
  const fromEngine = old.engine
  if (!fromEngine) throw new Error('Session has no engine')
  if (engineDriver(fromEngine).navigationBusy?.(old))
    throw new Error('History navigation must be reconciled before switching engines')
  const known = old.conversation ? loadManifest(old.conversation.dir) : null
  if (old.conversation && !known) throw new UnreadableManifestError()
  debugLog('Switching engine', { sessionId, from: fromEngine, to: target.engine, model: target.model })

  const folderSuffix = old.cwd ? '-' + sanitizeDirName(old.cwd) : ''
  const sessionsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix)
  // First hold, before any await: no engine's identity is published; a concurrent switch stops here.
  const identity = holdConversationIdentity(old)
  // Until the switch commits, the background sync stays off this conversation.
  const releaseSync = known ? holdConversationSync({ id: known.id, dir: known.dir }) : () => {}
  let stagedDir: string | undefined
  // The leaving instance's hook declarations; the switch's hook summary waits for its SessionEnd.
  rememberSessionHooks(old)
  holdHookSummary(sessionId)
  try {
    old.segmentPump?.flush()
    const nativeId = known ? activeSegment(known).nativeId : old.cliConversationId
    const native = nativeTranscriptPath({ settingsDir: old.settingsDir, nativeId })
    const settle = async (interrupt: boolean) => {
      const stopped = await settleSwitchTurn(old, engineDriver(fromEngine), native, shownTurn, interrupt)
      if (stopped.timedOut) warnLog('Engine switch: native turn end timed out', { sessionId, engine: fromEngine })
      // Flush only after the native writer has had its interruption grace period.
      old.segmentPump?.flush()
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
    return await runEngineSwitch({
      old,
      known,
      fromEngine,
      sessionsDir,
      target,
      ws,
      userName,
      tokenId,
      t0,
      settle,
      identity,
      keepHistory,
    })
  } finally {
    identity.finish(null)
    if (stagedDir) UnifiedLog.removeDirectory(stagedDir)
    releaseSync()
    if (!isRetiring(old)) {
      // Abandoned before the leaving engine stopped: it keeps the chat and its declarations.
      keepSessionHooks(old)
      abandonHookSummary(old.id)
    }
  }
}
