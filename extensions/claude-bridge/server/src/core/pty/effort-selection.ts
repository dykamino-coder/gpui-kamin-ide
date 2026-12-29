// Which level of effort the person picked for a conversation (INC-2026-0099).

import { conversationChoices } from './conversation-choice'
import { isEffortLevel } from './live-switch'
import { lastEffortEntryForResume } from './session-resume-helpers'

const efforts = conversationChoices('effort', isEffortLevel)

export const rememberEffortSelection = efforts.remember
export const prepareEffortSelection = efforts.prepare
export const readEffortSelection = efforts.read
export const forgetEffortSelection = efforts.forget
export const effortForResumeWithSelection = efforts.forResume

/** The `--effort` level for a resumed Claude conversation, or null when
 *  neither a choice nor the transcript names a level the CLI accepts. */
export function effortForResume(settingsDir: string, conversationId: string): string | null {
  return efforts.forResume(conversationId, lastEffortEntryForResume(settingsDir, conversationId))
}
