import type { PtySession } from '../types/pty'
import { noteSegmentModel } from '../conversation/running-segment'
import { acceptedWrite } from '../utils/accepted-write'
import { engineOrLegacy } from '../engine/engines'
import { readEffortSelection, rememberEffortSelection } from './effort-selection'
import { engineDriver } from './engine-drivers'
import { readModelSelection, rememberModelSelection } from './model-selection'
import { prepareModelNotices } from './model-switch-note'
import { recordInPlaceModelSwitch } from './model-switch-record'

export const unavailable = 'Cannot read chat settings. Check the disk and permissions, then retry.'

/** The choices this pick rewrites can be read and written. */
export function canChangeSettings(session: PtySession, model: boolean): boolean {
  const id = session.cliConversationId
  const choices = engineDriver(engineOrLegacy(session.engine)).inPlace?.[model ? 'model' : 'effort']
  // Restart-only paths prepare the combined tuple in restartWithSettings.
  if (!id || !choices) return true
  try {
    if (choices.includes('model')) readModelSelection(id)
    if (choices.includes('effort')) readEffortSelection(id)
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
