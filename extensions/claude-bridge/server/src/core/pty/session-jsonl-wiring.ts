import { restoreMessageFileEntry } from './message-file'
// Transcript watcher wiring shared by every engine. Claude CLI writes its
// JSONL itself; a codex session writes Bridge's normalized projection into the
// same slug directory, so both are tailed, replayed, paged and indexed by the
// one JsonlWatcher. Moved verbatim from createAdmittedSession (session-core).
import { noteScheduledWakeups } from './scheduled-wakeup'
import { notePlanTranscript } from './plan-transcript'
import { conversationIdentityStamp, declareConversationIdentity } from './session-conversation-identity'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { debugLog, warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { JsonlWatcher } from './jsonl-watcher'
import { sessionCliControl } from './session-cli-control'
import { startSegmentPump } from '../conversation/conversation'
import { conversationSubagentsDirs, segmentSubagentsDir } from '../conversation/segment-subagents'
import { createSingleEngineSwitchMerger } from '../conversation/switch-record'
import { scheduleConversationSync } from './conversation-sync'
import { leanEntries } from './jsonl-projection'
import { withBridgeNotices } from './restart-notice'
import { publishSessionTitle, sendToClient, socketWritable, trySendToClient } from './session-io'
import { extractTranscriptTitle } from './session-title'
import { handleJsonlUserEntry } from './session-stats-recorder'
import { accumulateJsonlStats, resetJsonlStats } from './session-jsonl-stats'
import { conversationCostPublisher } from './conversation-cost-publisher'
import type { PtySession, SessionConfig } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { hookNoticeEntries, flushHookNotices } from '../hooks/hook-notices'
import { noteDisplayedMessages } from '../hooks/message-display'

export interface JsonlWiringHooks {
  /** Persist old→new id when the conversation file changes (auto-compact). */
  recordCompactLink(oldId: string, newId: string): void
  /** Called with every adopted conversation id (proxy usage attribution). */
  onConversationId?(conversationId: string): void
  engine?: AgentEngineId
  /** A projected thread retains its file across model turns and compaction. */
  fixedTranscript?: string
}

/** The client frame for transcript records, one projection for a session's
 *  watcher and an opening's history preview (session-history-preview.ts).
 *  `replay: true` marks history/preview batches outside file order: the client
 *  must not move its mirror cursor by them (records went missing otherwise). */
export function transcriptFrames(
  engine: AgentEngineId | undefined,
  conversation: boolean,
  sessionId: string,
  settingsDir?: string,
) {
  const switchMerger = createSingleEngineSwitchMerger()
  return {
    reset: () => switchMerger.reset(),
    entries(entries: JsonlEntry[], replay: boolean | undefined, currentFile: string | null) {
      const merged: JsonlEntry[] =
        replay && !conversation && capabilitiesOf(engine)?.switchMarkers === 'sidecar' && currentFile
          ? switchMerger.merge(currentFile, entries)
          : entries
      // A turn a server restart cut shows its service row (restart-notice.ts).
      const withSwitches = replay && currentFile ? withBridgeNotices(currentFile, merged) : merged
      return {
        type: 'jsonl:entries' as const,
        entries: leanEntries(
          (replay ? [...withSwitches, ...hookNoticeEntries(sessionId)] : withSwitches).map((entry) =>
            restoreMessageFileEntry(entry, settingsDir),
          ),
        ),
        ...(replay ? { replay: true } : {}),
      }
    },
  }
}

export function attachSessionJsonlWatcher(
  session: PtySession,
  config: SessionConfig,
  startTime: number,
  hooks: JsonlWiringHooks,
): void {
  // An engine switch starts the joining engine before the conversation moves
  // to it: its transcript is attached once the switch commits (session-core).
  if (config.deferTranscript) {
    session.attachTranscript = () => {
      session.attachTranscript = undefined
      startJsonlWatcher(session, config, startTime, hooks)
    }
    return
  }
  startJsonlWatcher(session, config, startTime, hooks)
}

function startJsonlWatcher(
  session: PtySession,
  config: SessionConfig,
  startTime: number,
  hooks: JsonlWiringHooks,
): JsonlWatcher {
  const sessionId = session.id
  // Bind frames to this watcher's file, even while the launcher's next
  // identity has already been announced and the old tail is being stopped.
  let identityStamp = conversationIdentityStamp(session)
  const captureSubagentSender = () => {
    const owner = identityStamp
    return (agentName: string, entries: JsonlEntry[], agentId?: string) =>
      trySendToClient(session.ws, {
        type: 'jsonl:subagent-entries',
        ...owner,
        agentName,
        agentId,
        entries: leanEntries(entries),
      })
  }
  const { tokenId, userName } = session
  // A multi-engine conversation shows the client its unified log (in the
  // conversation's own directory, already on disk); the engine's native
  // transcript is copied into it by the segment pump.
  const conversation = session.conversation
  const settingsDir = conversation?.dir ?? session.settingsDir
  if (conversation) {
    startTime = 0
    session.segmentPump = startSegmentPump(conversation, () => scheduleConversationSync(conversation)) ?? undefined
  }
  const frames = transcriptFrames(hooks.engine, !!conversation, sessionId, settingsDir)
  // An engine switch hands over the leaving watcher's place in the same file (session-core).
  const history = session.continuedHistory ?? config.history
  session.continuedHistory = undefined
  // All watcher callbacks send via session.ws (not the captured ws) so a
  // reattached client keeps receiving entries.
  const jsonlWatcher: JsonlWatcher = new JsonlWatcher(
    startTime,
    (entries, replay) => {
      if (!replay) noteScheduledWakeups(session, entries)
      if (!replay && capabilitiesOf(hooks.engine)?.planDecisionsInTranscript === true)
        notePlanTranscript(session, entries)
      const outcome = trySendToClient(session.ws, {
        ...frames.entries(entries, replay, jsonlWatcher.getFilePath()),
        ...identityStamp,
      })
      if (outcome === 'sent')
        noteDisplayedMessages(
          session,
          entries.map((entry) => restoreMessageFileEntry(entry, settingsDir)),
          replay,
        )
      return outcome
    },
    (status) => sendToClient(session.ws, { type: 'jsonl:status', ...status, ...identityStamp }),
    (entry) => handleJsonlUserEntry(session, restoreMessageFileEntry(entry, settingsDir)),
    settingsDir,
    (conversationId, reason) => {
      // Смена id (авто-compact → новый файл): помнить ПРЕЖНИЕ id — клиент,
      // перезапустившийся со старым id из metadata, обязан находить эту живую
      // сессию (finder ниже матчит и по alias'ам); плюс персист линка
      // old→new, чтобы холодный резюм после смерти PTY дошёл до свежего
      // файла, а не воскрешал скомпакченный (инцидент «откат чата»).
      const prev = session.cliConversationId
      declareConversationIdentity(session, conversationId, reason !== 'resume' ? hooks.recordCompactLink : undefined)
      identityStamp = conversationIdentityStamp(session)
      flushHookNotices(session)
      hooks.onConversationId?.(conversationId)
      // INC-2026-0070: every identity the client is told to adopt, old→new.
      // `discovered` with previousRef equal to conversationRef confirms the
      // resumed id; a fresh session's first discovery has no previousRef.
      lifecycleLog('conversation_id', {
        sessionId,
        conversationId,
        previousConversationId: prev ?? undefined,
        idSource: reason === 'resume' ? 'resumed' : prev && prev !== conversationId ? 'changed' : 'discovered',
      })
      debugLog('JSONL conversationId discovered', { sessionId, conversationId })
      // Map JSONL session → PTY token so the JSONL sweeper can attribute
      // jsonl_events rows to the right API token (Stats panel + per-token
      // session list rely on this). DuckDB is async — wrap in a fire-and-
      // forget IIFE so we don't change the JsonlWatcher callback signature.
      void (async () => {
        try {
          const { getDb } = await import('../stats/database/lifecycle')
          const { writeSessionToken } = await import('../stats/database/session-owners')
          const db = await getDb()
          const realCwd = config.cwd || null
          const titleAtInsert = session.sessionTitle || null
          const engine = hooks.engine ?? 'claude'
          // Serialised with the JSONL sweeper, which inserts the same
          // session_tokens row on first sight of the file: two writers on
          // one key would fail a COMMIT, and DuckDB turns that into a
          // process-killing FatalException (stats/database/write-lock.ts).
          await writeSessionToken(db, conversationId, async () => {
            await db.run(
              `INSERT INTO session_tokens (session_id, token_id, user_name, cwd, title, created_at, deleted, engine)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?)
               ON CONFLICT (session_id) DO NOTHING`,
              [conversationId, tokenId, userName, realCwd, titleAtInsert, new Date().toISOString(), engine],
            )
            await db.run(
              `UPDATE session_tokens
               SET token_id = ?,
                   user_name = ?,
                   cwd = COALESCE(NULLIF(cwd, ''), ?),
                   title = COALESCE(NULLIF(title, ''), ?)
               WHERE session_id = ? AND (token_id IS NULL OR token_id = '')`,
              [tokenId, userName, realCwd, titleAtInsert, conversationId],
            )
            // The sweeper may have inserted the row first without an engine.
            await db.run(`UPDATE session_tokens SET engine = ? WHERE session_id = ? AND engine IS NULL`, [
              engine,
              conversationId,
            ])
          })
          // The stats rollup carries the session owner; this may have just set it.
          const { markRollupSessionsDirty } = await import('../stats/database/rollup')
          await markRollupSessionsDirty(db, [conversationId])
        } catch (err) {
          warnLog('session_tokens insert failed', { conversationId, error: String(err) })
        }
      })()
    },
    captureSubagentSender(),
    () => {
      frames.reset()
      resetJsonlStats(session)
      conversationCostPublisher(session).reset()
    },
    (entry, end, file) => {
      accumulateJsonlStats(session, entry)
      conversationCostPublisher(session).accept(entry, end, file)
      const detected = extractTranscriptTitle(restoreMessageFileEntry(entry, settingsDir))
      if (detected) publishSessionTitle(session, detected.title, detected.source)
    },
    // Bulk replay only goes out while the CURRENT socket (reattach swaps it)
    // is open and under the replay high-water mark.
    () => socketWritable(session.ws),
    history,
    captureSubagentSender,
  )
  // Sub-agents live under each engine's native session: the reader follows the running one, the index all.
  if (conversation) {
    jsonlWatcher.subagentsDirOf = () => segmentSubagentsDir(conversation)
    jsonlWatcher.childDirsOf = () => conversationSubagentsDirs(conversation)
  }
  // A child that started before this engine process ended with its own (INC-2026-0186).
  jsonlWatcher.processStartedAt = () => session.createdAt?.getTime()
  // Read receipts: the server finds the stored prompt row itself.
  jsonlWatcher.onEntries = (entries) => sessionCliControl(session)?.transcript(entries)
  jsonlWatcher.onRead = () => sessionCliControl(session)?.output()
  session.jsonlWatcher = jsonlWatcher
  jsonlWatcher.start(conversation ? undefined : hooks.fixedTranscript)
  // The Agents reader may have opened a subagent before this watcher existed.
  if (session.subagentSelection) jsonlWatcher.selectSubagent(session.subagentSelection)
  return jsonlWatcher
}
