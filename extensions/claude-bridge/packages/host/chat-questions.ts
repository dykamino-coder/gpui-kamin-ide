// A question belongs to its chat, not to the tab that showed it: closing the
// tab puts it aside, on disk, and the chat's next tab shows it again. Its
// answer then goes to the chat as a message, which wakes it.
import { createHash } from 'node:crypto'
import type { NativeSubmissions } from './main/native-submissions'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'
import { LeftQuestions } from '@kamin/bridge-client/host'
import type { NativeDrafts } from './main/ipc/drafts'
import { flushStateWrites } from './state-writer'
import { bridgeStatePath } from './main/bridge-state'
import { cancelTabQuestions, settleSavedAnswer, type QuestionChats } from './main/mcp/tools/question-cards'
import { reopenQuestion } from './main/mcp/tools/ui-tools'
import { SettingsFile } from './main/settings-file'
import type { TabManager } from './main/tab-manager'
import type { Tab } from './main/tabs/tab'

const chatOf = (tab: Tab) => tab.conversationId ?? tab.connection.getConversationId()

/** A reopened card gets the same bounded id even in a replacement tab. */
function cardSubmissionId(tabs: TabManager, tabId: string, key: string): string {
  const chat = tabs.getConnection(tabId)?.getConversationId()
  if (!chat) throw new Error('Question has no conversation')
  return 'card-' + createHash('sha256').update(JSON.stringify([chat, key])).digest('hex')
}

type Ledger = Pick<NativeSubmissions, 'submitMessage' | 'decision'>

/** Only a still-open card in the same plan may complete a permission transition. */
export function restoreCard(tabs: TabManager, ledger: Ledger, tab: string, key: string): boolean {
  const connection = tabs.getConnection(tab)
  if (!connection?.getConversationId()) return false
  const card = ledger.decision(tab, cardSubmissionId(tabs, tab, key))
  if (!card || card.key !== key) return false
  if (card.mode) {
    const before = connection.getPermissionSelection()?.beforePlan
    if (before && JSON.stringify(before) === card.before) {
      if (card.mode === 'previous' || !connection.selectPermissionMode(card.mode)) connection.finishPlanMode()
    }
  }
  return true
}

export async function submitCard(tabs: TabManager, ledger: Ledger, tab: string, text: string, key: string,
  accepted?: () => void, mode?: string): Promise<boolean> {
  const id = cardSubmissionId(tabs, tab, key)
  const before = mode && JSON.stringify(tabs.getConnection(tab)?.getPermissionSelection()?.beforePlan)
  const card = { key, mode, before }
  let saved = false
  const recorded = () => {
    saved = true
    try { accepted?.() } catch { console.warn('[bridge] Plan state could not be updated after acceptance') }
  }
  try {
    const ok = await ledger.submitMessage(tab, text, id, { source: undefined, draft: undefined, accepted: recorded, card })
    if (ok || saved) return !mode || await flushStateWrites()
  } catch {
    // Dispatch can fail after admission. Only the journal owns retries then.
    if (saved) return !mode || await flushStateWrites()
    return false
  }
  return restoreCard(tabs, ledger, tab, key) && (!mode || await flushStateWrites())
}

/** What a question card needs of the chat that asked. */
export const questionChats = (tabs: TabManager, submissions: Ledger): QuestionChats => ({
  conversation: (tabId) => tabs.getConnection(tabId)?.getConversationId() ?? undefined,
  send: (tabId, text, id, accepted, mode) => submitCard(tabs, submissions, tabId, text, id, accepted, mode),
  hold: (tabId, ...card) => tabs.getConnection(tabId)?.leftCards.hold(...card) ?? (() => {}),
})

/** `unsettled`: the cards of a tab that left no receipt. */
export function keepChatQuestions(tabs: TabManager, ledger: NativeSubmissions, drafts: NativeDrafts): LeftQuestions {
  const file = new SettingsFile(bridgeStatePath('open-questions.json'), 'Answer in your own words in the chats that waited for you.')
  const left = new LeftQuestions({
    load: () => { const saved = file.read(); return saved === 'unreadable' ? undefined : saved },
    save: (chats) => { file.write(chats) },
  })
  tabs.onTabClosed = (tab) => {
    const cards = ledger.unsettledQuestions(tab.id)
    // The receipts go out first: the tab's own cards are gone from here on.
    cancelTabQuestions(tab.id)
    const chat = chatOf(tab)
    if (chat) left.leave(chat, cards)
  }
  const recover = (tabId: string) => {
    const tab = tabs.getTab(tabId)
    const chat = tab && chatOf(tab)
    if (!tab || !chat) return
    for (const { channel, card } of left.of(chat)) {
      const ask = channel === 'ask-user-question'
      const id = card.requestId
      if (!restoreCard(tabs, ledger, tabId, (ask ? 'ask-' : 'plan-') + id)) continue
      void flushStateWrites().then(ok => {
        if (!ok || tabs.getTab(tabId) !== tab || chatOf(tab) !== chat) return
        if (ask) settleSavedAnswer(tabId, id)
        else tab.connection.settleSavedPlan(id)
      })
    }
  }
  drafts.onBound(recover)
  ledger.onRestored = recover
  const created = tabs.onTabCreated
  tabs.onTabCreated = (tab) => {
    created?.(tab)
    const chat = chatOf(tab)
    for (const { channel, card } of chat ? left.of(chat) : [])
      if (channel === 'ask-user-question') reopenQuestion(tab.id, card as unknown as Parameters<typeof reopenQuestion>[1])
      else tab.connection.reopenPlan(card as unknown as ElicitationRequest)
    recover(tab.id)
  }
  tabs.onConversationDeleted = (conversationId) => left.forget(conversationId)
  return left
}
