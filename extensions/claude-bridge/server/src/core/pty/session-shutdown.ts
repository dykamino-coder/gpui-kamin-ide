// Stopping every session of a server that is going away.
import { debugLog, warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { interruptedTurn } from './restart-notice'
import { archiveSession } from './session-archive'
import { closeSessionQueues } from './session-exit-queue'
import { freezeTurnState } from './session-publication'
import { leaveQuestionsOpen } from './questions-left-open'
import { pendingMcpCalls, rejectAllPending } from './session-mcp-call'
import { sessions } from './session-registry'
import { killPtyAndWait } from './session-stop'

/**
 * Graceful shutdown: stop every CLI and wait for its exit (bounded by the kill
 * escalation), copy its last native lines into the conversation log, archive
 * its transcript. Its settings folder is kept exactly as a normal exit keeps
 * it, so every engine's chat resumes after a restart. The per-session exit
 * path (client notices, hooks) is not run: the server is going away; a turn it cuts gets its notice.
 */
export async function shutdownAll(): Promise<void> {
  debugLog('Shutting down all PTY sessions', { count: sessions.size })
  const all = [...sessions]
  sessions.clear()
  await Promise.all(
    all.map(async ([id, session]) => {
      lifecycleLog('session_destroy', { sessionId: id, reason: 'shutdown' })
      const asked = leaveQuestionsOpen(session, [
        ...[...pendingMcpCalls.values()].filter((call) => call.sessionId === id).map((call) => call.toolName),
        ...[...session.pendingElicitations.values()].map((question) => question.toolName),
      ])
      const interrupted = interruptedTurn(session, 'server_restart')
      freezeTurnState(id)
      session.outputDebounce?.dispose()
      closeSessionQueues(session)
      await killPtyAndWait(session)
      try {
        session.jsonlWatcher?.stop()
        session.statusLineWatcher?.stop()
        session.segmentPump?.stop()
      } catch (error) {
        warnLog('Shutdown: last conversation copy failed', { sessionId: id, error: String(error) })
      }
      // An open question carries the turn on: its answer is the next message.
      if (!asked) interrupted?.()
      await archiveSession(session)
      try {
        session.ws.close()
      } catch {
        // Already closed.
      }
      closeToolNotificationStream(id)
      if (session.streamingProxy) {
        void session.streamingProxy.stop().catch(() => {
          /* swallow */
        })
        session.streamingProxy = undefined
      }
      // The settings folder stays, as on a normal exit (cleanupSession): engines resume from it.
    }),
  )

  rejectAllPending('Server shutting down')
}
