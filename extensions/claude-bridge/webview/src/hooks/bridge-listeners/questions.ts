import type { ElicitationRequest, PermissionRequest } from '@kamin/bridge-contracts/types'
import { showToast } from '../../signals/toasts'
import { cardTab, keepStanding, reopenQuestion, settleQuestion, showQuestion } from '../../signals/widgets'
import { returnLeft, returnTyped } from '../../lib/question-leave'
import type { ListenerPage } from './page'

export function listenToQuestions({ bridge, role }: ListenerPage): () => void {
  // Only the chat draws the cards. The other pages have their list, not their words.
  const giveBack: typeof returnTyped = role === 'chat' ? returnTyped : () => {}
  // Question and permission cards: one per tab + kind + request id. A
  // second question never evicts the first; a card leaves only on its
  // recipient's receipt (answered, cancelled or unknown there).
  const unsubElicitation = bridge.onElicitationRequest((tabId: string, req: ElicitationRequest) =>
    showQuestion(tabId, 'elicitation', req.requestId, { tabId, request: req }))

  // A stopped turn takes its cards along, with what was being typed there.
  const unsubElicitationResolved = bridge.onElicitationResolved?.((tabId, data) => {
    giveBack(tabId, 'elicitation', data.requestId)
    settleQuestion(tabId, data.requestId, 'elicitation', data)
  }) ?? (() => {})

  const unsubPermission = bridge.onPermissionRequest((tabId: string, req: PermissionRequest) =>
    showQuestion(tabId, 'permission', req.requestId, { tabId, request: req }))

  const unsubPermissionResolved = bridge.onPermissionResolved((tabId, data) =>
    settleQuestion(tabId, data.requestId, 'permission', data))

  const unsubAskUser = bridge.onAskUserQuestion((tabId: string, data) =>
    showQuestion(tabId, 'askUser', data.requestId, { tabId, data }))

  const unsubAskUserResolved = bridge.onAskUserResolved?.((tabId, data) => {
    if (tabId) giveBack(tabId, 'askUser', data.requestId)
    settleQuestion(tabId ?? undefined, data.requestId, 'askUser')
  }) ?? (() => {})

  // The answer never reached its chat: that card can be answered again.
  const unsubQuestionUndelivered = bridge.onQuestionUndelivered?.((tabId, data) => {
    if (data.kind !== 'askUser' && data.kind !== 'elicitation') return
    if (reopenQuestion(tabId, data.kind, data.requestId))
      showToast({ type: 'error', title: 'Answer not delivered', message: data.reason })
  }) ?? (() => {})

  const unsubStanding = bridge.onQuestionsStanding?.(standing => {
    keepStanding(standing, card => giveBack(cardTab(card), card.type, card.requestId))
    if (role === 'chat') returnLeft()
  }) ?? (() => {})

  return () => {
    unsubStanding()
    unsubElicitation()
    unsubElicitationResolved()
    unsubPermission()
    unsubPermissionResolved()
    unsubAskUser()
    unsubAskUserResolved()
    unsubQuestionUndelivered()
  }
}
