import { restoreMessageFileEntry } from './message-file'
// Transcript watcher wiring shared by every engine. Claude CLI writes its
// JSONL itself; a codex session writes Bridge's normalized projection into the
// same slug directory, so both are tailed, replayed, paged and indexed by the
// one JsonlWatcher.
import { noteLiveRecords } from './live-records'
import { noteSubmissionRows } from './submission-receipts'
import { promptProjection } from './attachment-rows'
import { conversationIdentityStamp, declareConversationIdentity } from './session-conversation-identity'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { debugLog, warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { JsonlWatcher } from './jsonl-watcher'
import { ownsNativeTranscript } from './leave-conversation'
import { sessionCliControl } from './session-cli-control'
import { startSegmentPump } from '../conversation/running-segment'
import { transcriptPathOf } from '../conversation/native-paths'
import { conversationSubagentsDirs, segmentSubagentsDir } from '../conversation/segment-subagents'
import { createSingleEngineSwitchMerger } from '../conversation/switch-record'
import { scheduleConversationSync } from './conversation-sync'
import { leanEntries } from './jsonl-projection'
import { withBridgeNotices } from './restart-notice'
import { publishSessionTitle, sendToClient, socketWritable, trySendToClient } from './session-io'
import { recordTitle } from './title-author'
import { handleJsonlUserEntry } from './session-stats-recorder'
import { accumulateJsonlStats, resetJsonlStats } from './session-jsonl-stats'
import { VERSION } from '../config'
import { pagedIndexStore } from '../stats/database/paged-index-store'
import { PagedIndexCache } from './paged-index-cache'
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
  onConversationId?(conversationId: string, separate?: boolean): void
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
          (replay ? [...withSwitches, ...hookNoticeEntries(sessionId)] : withSwitches).map(
            promptProjection(settingsDir),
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
  // Frames keep this watcher's identity, even once the launcher announced the next one.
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
  // A multi-engine conversation shows its unified log, already on disk; the
  // segment pump copies the engine's native transcript into it.
  const conversation = session.conversation
  // `/clear` moves the session out of the shared chat (leave-conversation.ts).
  const root = () => session.conversation?.dir ?? session.settingsDir
  if (conversation) {
    startTime = 0
    const synced = () => scheduleConversationSync(conversation)
    const accepts = (id: string) => ownsNativeTranscript(session, id)
    session.segmentPump = startSegmentPump(conversation, synced, undefined, accepts) ?? undefined
  }
  let frames = transcriptFrames(hooks.engine, !!conversation, sessionId, root())
  const history = session.continuedHistory ?? config.history
  session.continuedHistory = undefined
  // Watcher callbacks send via session.ws: a reattached client keeps receiving entries.
  const publishTitle = (entry: JsonlEntry, refused?: boolean) => {
    const detected = recordTitle(session, restoreMessageFileEntry(entry, root()), refused)
    if (detected && detected.source !== 'refused') publishSessionTitle(session, detected.title, detected.source)
    return detected?.source
  }
  const jsonlWatcher: JsonlWatcher = new JsonlWatcher(
    startTime,
    (entries, replay) => {
      noteSubmissionRows(session, entries)
      if (!replay) noteLiveRecords(session, hooks.engine, entries)
      const frame = frames.entries(entries, replay, jsonlWatcher.getFilePath())
      const outcome = trySendToClient(session.ws, { ...frame, ...identityStamp })
      if (outcome === 'sent') {
        const socket = session.ws
        const owner = identityStamp
        noteDisplayedMessages(session, frame.entries, replay, (messageId, displayContent) => {
          // A delayed presentation result must never follow a reconnect or an engine switch.
          if (session.ws !== socket || session.jsonlWatcher !== jsonlWatcher || identityStamp !== owner) return
          sendToClient(socket, { type: 'jsonl:display', sessionId, messageId, displayContent })
        })
      }
      return outcome
    },
    (status) => sendToClient(session.ws, { type: 'jsonl:status', ...status, ...identityStamp }),
    (entry) => handleJsonlUserEntry(session, restoreMessageFileEntry(entry, root())),
    root(),
    (conversationId, reason) => {
      // The id changed (an auto-compact opened a new file): the former ids stay
      // known, so a client restarted with an old one finds this live session, and
      // the old→new link is stored, so a cold resume after the PTY's death reaches
      // the newest file, not the one before the compaction.
      const prev = session.cliConversationId
      if (reason === 'separate') frames = transcriptFrames(hooks.engine, false, sessionId, root())
      const successor = reason === undefined || reason === 'continued'
      declareConversationIdentity(session, conversationId, successor ? hooks.recordCompactLink : undefined, successor)
      identityStamp = conversationIdentityStamp(session)
      flushHookNotices(session)
      hooks.onConversationId?.(conversationId, reason === 'separate')
      // INC-2026-0070: every identity the client is told to adopt, old→new. A fresh
      // session's first discovery has no previousRef.
      lifecycleLog('conversation_id', {
        sessionId,
        conversationId,
        previousConversationId: prev ?? undefined,
        idSource: reason === 'resume' ? 'resumed' : prev && prev !== conversationId ? 'changed' : 'discovered',
      })
      debugLog('JSONL conversationId discovered', { sessionId, conversationId })
      // The JSONL sweeper attributes jsonl_events rows to the API token by this
      // record. DuckDB is async: nothing waits for it.
      void (async () => {
        try {
          const { getDb } = await import('../stats/database/lifecycle')
          const { recordDiscoveredSession } = await import('../stats/database/session-owners')
          const db = await getDb()
          await recordDiscoveredSession(
            db,
            conversationId,
            tokenId,
            userName,
            config.cwd || null,
            session.sessionTitle || null,
            hooks.engine ?? 'claude',
          )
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
      conversationCostPublisher(session).reset(jsonlWatcher.getFilePath())
    },
    (entry, end, file, start, toolCalls) => {
      accumulateJsonlStats(session, entry)
      conversationCostPublisher(session).accept(entry, end, file, toolCalls)
      const source = publishTitle(entry)
      if (source) jsonlWatcher.noteTitle(source, start, end)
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
  jsonlWatcher.openIndexCache = () =>
    new PagedIndexCache(
      session,
      conversationCostPublisher(session),
      pagedIndexStore(session, async () => (await import('../stats/database/lifecycle')).getDb()),
      VERSION + '/6',
      publishTitle,
    )
  jsonlWatcher.onStatsReady = (file) => conversationCostPublisher(session).finishReplay(file)
  // A child that started before this engine process ended with its own (INC-2026-0186).
  jsonlWatcher.processStartedAt = () => session.createdAt?.getTime()
  // Read receipts: the server finds the stored prompt row itself, with no client too.
  jsonlWatcher.onEntries = (entries) => sessionCliControl(session)?.transcript(entries)
  jsonlWatcher.rowsWanted = () => !!sessionCliControl(session)?.liveWork()
  jsonlWatcher.onRead = () => sessionCliControl(session)?.output()
  session.jsonlWatcher = jsonlWatcher
  const resumed = config.resumeConversationId && transcriptPathOf(session.settingsDir, config.resumeConversationId)
  if (conversation) jsonlWatcher.start()
  else jsonlWatcher.start(hooks.fixedTranscript, resumed)
  // The Agents reader may have opened a subagent before this watcher existed.
  if (session.subagentSelection) jsonlWatcher.selectSubagent(session.subagentSelection)
  return jsonlWatcher
}
