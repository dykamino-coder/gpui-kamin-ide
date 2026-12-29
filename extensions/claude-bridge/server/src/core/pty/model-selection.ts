// Which model the person picked for a conversation (INC-2026-0053).

import { conversationChoices } from './conversation-choice'

const models = conversationChoices('model', (value) => typeof value === 'string' && value !== '')

export const rememberModelSelection = models.remember
export const prepareModelSelection = models.prepare
export const readModelSelection = models.read
export const forgetModelSelection = models.forget
export const modelForResumeWithSelection = models.forResume
