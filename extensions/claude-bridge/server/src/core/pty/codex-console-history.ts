// What the Bridge Console of a ChatGPT chat shows of the conversation before
// this start.
import { recentConsoleMessages } from '../codex/console-history'
import type { VirtualPty } from '../codex/virtual-pty'
import { unifiedLogPath } from '../conversation/conversation-ref'
import type { PtySession, SessionConfig } from '../types/pty'
import type { CodexPlacement } from './codex-thread-start'
import { codexTranscriptPath } from './codex-transcript-state'
import { startupStep } from './session-startup'

/** The text for the start of the console; '' for a new conversation. */
export async function earlierMessages(
  config: SessionConfig,
  { settingsDir, resumeThreadId }: CodexPlacement,
  projectsDir: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { conversation } = config
  if (conversation && !config.deferTranscript)
    return startupStep(signal, 'Reading conversation', () => recentConsoleMessages(unifiedLogPath(conversation), null))
  if (!resumeThreadId) return ''
  const file = codexTranscriptPath(settingsDir, resumeThreadId, projectsDir)
  return startupStep(signal, 'Reading Codex history', () => recentConsoleMessages(file, resumeThreadId))
}
/** Whether initial Codex console history should be emitted immediately on
 *  session creation (false on `deferTranscript`, where `attachTranscript`
 *  emits the committed unified log once the switch finishes). */
export function shouldEmitInitialConsoleHistory(params: {
  hasConversation: boolean
  deferTranscript: boolean
  resumedSameThread: boolean
}): boolean {
  if (params.deferTranscript) return false
  return params.hasConversation || params.resumedSameThread
}

/** On an engine switch (`deferTranscript`), the unified log is committed just
 *  before `attachTranscript` runs: the transferred turns go to the console then. */
export function showTransferredTurns(session: PtySession, config: SessionConfig, console: VirtualPty): void {
  const { conversation } = config
  const attach = session.attachTranscript
  if (!conversation || !config.deferTranscript || !attach) return
  session.attachTranscript = () => {
    attach()
    void recentConsoleMessages(unifiedLogPath(conversation), null).then((history) => {
      if (history) console.emit(history)
    })
  }
}
