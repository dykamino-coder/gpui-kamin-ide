import type { PtySession } from '../types/pty'
import { noteSegmentModel } from '../conversation/running-segment'
import { acceptedWrite } from '../utils/accepted-write'
import { readEffortSelection, rememberEffortSelection } from './effort-selection'
import { readModelSelection, rememberModelSelection } from './model-selection'
import { prepareModelNotices } from './model-switch-note'
import { recordInPlaceModelSwitch } from './model-switch-record'

export const unavailable = 'Cannot read chat settings. Check the disk and permissions, then retry.'

/** Both selectors may also change the other value (model defaults, agy variants). */
export function canChangeSettings(session: PtySession, model: boolean): boolean {
  const id = session.cliConversationId
  // Restart-only paths prepare the combined tuple in restartWithSettings.
  if (!id || (session.engine !== 'codex' && !(session.engine === 'antigravity' && !model))) return true
  try {
    if (model || session.engine === 'antigravity') readModelSelection(id)
    readEffortSelection(id)
    if (model) prepareModelNotices()
    return true
  } catch {
    return false
  }
}

export async function rememberApplied(
  session: PtySession,
  before: { model?: string | null; effort?: string | null },
  isModel: boolean,
): Promise<void> {
  const { cliConversationId: id, model, effort } = session
  if (id && effort && effort !== before.effort) rememberEffortSelection(id, effort)
  if (!model || model === before.model) return
  if (id) rememberModelSelection(id, model)
  await acceptedWrite('marker:' + session.id, () => {
    if (session.model !== model || session.cliConversationId !== id || session.isRestarting) return
    if (isModel) return recordInPlaceModelSwitch(session, before.model ?? null, model)
    if (session.conversation) noteSegmentModel(session.conversation, model)
  })
}
