// A question belongs to its chat, not to the tab that showed it: closing the
// tab puts it aside, on disk, and the chat's next tab shows it again. Its
// answer then goes to the chat as a message, which wakes it.
import { randomUUID } from 'node:crypto'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'
import { LeftQuestions } from '@kamin/bridge-client/host'
import type { QuestionFrame } from '@kamin/bridge-client/transcript'
import { bridgeStatePath } from './main/bridge-state'
import { cancelTabQuestions, type QuestionChats } from './main/mcp/tools/question-cards'
import { reopenQuestion } from './main/mcp/tools/ui-tools'
import { SettingsFile } from './main/settings-file'
import type { TabManager } from './main/tab-manager'
import type { Tab } from './main/tabs/tab'

const chatOf = (tab: Tab) => tab.conversationId ?? tab.connection.getConversationId()

/** What a question card needs of the chat that asked. */
export const questionChats = (tabs: TabManager): QuestionChats => ({
  conversation: (tabId) => tabs.getConnection(tabId)?.getConversationId() ?? undefined,
  send: (tabId, text) => tabs.acts.submitText(tabId, text, randomUUID()),
  hold: (tabId, ...card) => tabs.getConnection(tabId)?.leftCards.hold(...card) ?? (() => {}),
})

/** `unsettled`: the cards of a tab that left no receipt. */
export function keepChatQuestions(tabs: TabManager, unsettled: (tabId: string) => QuestionFrame[]): LeftQuestions {
  const file = new SettingsFile(bridgeStatePath('open-questions.json'), 'Answer in your own words in the chats that waited for you.')
  const left = new LeftQuestions({
    load: () => { const saved = file.read(); return saved === 'unreadable' ? undefined : saved },
    save: (chats) => { file.write(chats) },
  })
  tabs.onTabClosed = (tab) => {
    const cards = unsettled(tab.id)
    // The receipts go out first: the tab's own cards are gone from here on.
    cancelTabQuestions(tab.id)
    const chat = chatOf(tab)
    if (chat) left.leave(chat, cards)
  }
  const created = tabs.onTabCreated
  tabs.onTabCreated = (tab) => {
    created?.(tab)
    const chat = chatOf(tab)
    for (const { channel, card } of chat ? left.of(chat) : [])
      if (channel === 'ask-user-question') reopenQuestion(tab.id, card as unknown as Parameters<typeof reopenQuestion>[1])
      else tab.connection.reopenPlan(card as unknown as ElicitationRequest)
  }
  tabs.onConversationDeleted = (conversationId) => left.forget(conversationId)
  return left
}
