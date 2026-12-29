// The model, the effort and the permission mode a Claude chat comes back with.
import type { EngineLaunch, ResumeSettings } from './engine-driver'
import { warnLog } from '../logging'
import { claudeModeForResume } from './claude-mode-resume'
import { retainClaudeMode } from './claude-permissions'
import { effortForResume, rememberEffortSelection } from './effort-selection'
import { modelForResumeWithSelection, rememberModelSelection } from './model-selection'
import { modelForResume } from './session-env'
import { lastModelEntryForResume } from './session-resume-helpers'
import type { PtySession } from '../types/pty'

/** The person's pick wins over the transcript while it is newer than the last
 *  answer: a model changed before the first answer is not in the transcript,
 *  and a restart brought the former one back (INC-2026-0053). `--effort`
 *  outranks the level the CLI would restore, so a restart carries the chat's
 *  level instead of the default (INC-2026-0099). */
export function claudeResumeSettings(settingsDir: string, resumed: string): ResumeSettings {
  const previous = modelForResumeWithSelection(resumed, lastModelEntryForResume(settingsDir, resumed))
  return {
    model: previous ? modelForResume(previous) : undefined,
    effort: effortForResume(settingsDir, resumed) ?? undefined,
  }
}

/** Fills in what the request left open. What the client asks for wins. */
export function resolveResumeSettings(launch: EngineLaunch): void {
  const { config, host, requestedResumeId, settingsDir, tokenId } = launch
  const resumed = config.resumeConversationId
  if (resumed && !(config.model && config.effort)) {
    const own = claudeResumeSettings(settingsDir, resumed)
    config.model ||= own.model
    config.effort ||= own.effort
  }
  if (requestedResumeId || resumed || config.conversation) {
    config.claudePermissionMode ??= claudeModeForResume(
      tokenId,
      config,
      requestedResumeId,
      settingsDir,
      host.followCompactLinks,
    )
  }
}

/** The model and the level this CLI runs with stay with its conversation. A new chat has no answer
 *  yet to read them back from: a restart would go on with the default model (INC-2026-0384). */
export function keepClaudeChoices(session: PtySession, conversationId: string): void {
  const { model, effort, settingsDir } = session
  try {
    const own = claudeResumeSettings(settingsDir, conversationId)
    if (model && !own.model) rememberModelSelection(conversationId, model)
    if (effort && !own.effort) rememberEffortSelection(conversationId, effort)
  } catch {
    warnLog('Could not keep the model of the chat')
  }
}

/** Saves the chat's mode under its id, or under `successor`. */
export function keepClaudeMode(session: PtySession, successor?: string): void {
  const mode = session.launchConfig?.claudePermissionMode
  if (!mode) return
  try {
    retainClaudeMode(session, mode, successor)
    if (!successor) delete session.launchConfig?.pristineClaudeId
  } catch {
    warnLog('Could not keep the permission mode of the chat')
  }
}
