// What a chat tells the person who is not looking at it: it waits for them, or
// it is done. A chat on the screen says both itself, so it needs no notice.
//
// Every card that waits for the person counts, whoever asked: a permission, a
// question, a plan, a connector's form. The question ledger holds them all; a
// lifecycle notification can also signal a wait without a card.
import type { AskUserQuestionCard } from '@kamin/bridge-contracts/api-prompts'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'
import { PLAN_TOOL } from '@kamin/bridge-contracts/plan-approval'
import type { SessionActivityUpdate } from '@kamin/bridge-client/protocol'
import type { QuestionFrame } from '@kamin/bridge-client/transcript'
import { closeToastsMatching, spawnToast } from './main/notifications/toast-window'
import type { TabManager } from './main/tab-manager'

type Card = Partial<AskUserQuestionCard> & Partial<Pick<ElicitationRequest, 'connector'>>
  & { requestId: string; toolName?: string; message?: string; serverName?: string; tabId?: string }

interface Asked { key: string; tabId: string; card: Card; words: (chat: string) => [title: string, text: string] }

const PLAN = 'A plan is waiting for your decision'
const QUESTION = 'A chat is waiting for your answer'
const CONNECTOR = 'A connector is waiting for your answer'

/** What the notice of each kind of card says. */
const WORDS: Readonly<Partial<Record<string, (card: Card, chat: string) => [title: string, text: string]>>> = {
  'permission-request': (_card, chat) => ['A chat is waiting for your permission', chat],
  'elicitation-request': ({ toolName, message, connector }, chat) =>
    toolName === PLAN_TOOL ? [PLAN, chat] : [connector ? CONNECTOR : QUESTION, message || chat],
  'ask-user-question': ({ isPlanApproval, questions, question }, chat) =>
    isPlanApproval ? [PLAN, chat] : [QUESTION, questions?.[0]?.question || question || chat],
  'mcp-elicitation-request': ({ serverName, message }, chat) =>
    [CONNECTOR, [serverName, message].filter(Boolean).join(': ') || chat],
}

/** `pageVisible`: a chat page is on the screen (it may be behind another panel)
 *  and takes what it is sent. Such a page draws the cards of the active chat at
 *  once, also while the history of that chat is still on its way.
 *  `open`: the cards without an answer. */
export function chatNotices(tabs: Pick<TabManager, 'hooks' | 'getActiveTabId' | 'getTab'> & Partial<Pick<TabManager, 'nativeName'>> & { acts: Pick<TabManager['acts'], 'markAsking' | 'isBeside'> },
  pageVisible: () => boolean, open: () => readonly QuestionFrame[]) {
  const onScreen = (tabId: string) => tabs.acts.isBeside(tabId) || (tabs.getActiveTabId() === tabId && pageVisible())
  const nameOf = (tabId: string, otherwise = 'Session') => {
    const tab = tabs.getTab(tabId)
    return tabs.nativeName?.(tabId) || tab?.sessionTitle || tab?.label || otherwise
  }
  /** The open cards that were seen, by the tab their notice belongs to. */
  const known = new Map<string, { tabId: string; requestId: string }>()
  const waiting = new Set<string>()
  let marked = new Set<string>()

  const asked = ({ channel, args }: QuestionFrame): Asked | undefined => {
    const words = WORDS[channel]
    // A connector's form is of the chat that called the connector. When no such
    // chat is known, every chat page shows it: it waits in the active one.
    const form = channel === 'mcp-elicitation-request'
    const card = args[form ? 0 : 1] as Card
    const chat = form ? card.tabId : args[0]
    const tabId = form ? chat ?? tabs.getActiveTabId() ?? '' : chat
    return words && typeof tabId === 'string'
      ? { key: JSON.stringify([channel, chat ?? null, card.requestId]), tabId, card, words: (name) => words(card, name) } : undefined
  }
  const closeNotice = (tabId: string, requestId: string) =>
    closeToastsMatching((shown) => shown.kind === 'question' && shown.requestId === requestId && shown.tabId === tabId)

  tabs.hooks.onSessionIdle = (tabId, rawTitle) => {
    if (onScreen(tabId)) return
    spawnToast({ kind: 'finished', tabId, title: 'Session finished', message: `«${nameOf(tabId, rawTitle)}» has answered.` })
  }

  return {
    observe(channel: string, args: unknown[]): void {
      const [id, frame] = args
      if (typeof id !== 'string') return
      let waits = false
      if (channel === 'session:activity') {
        const activity = frame as SessionActivityUpdate | undefined
        if (!activity?.hibernation && (!activity?.hookDriven || typeof activity.waiting !== 'boolean')) return
        waits = !activity.hibernation && activity.waiting === true
      } else if (channel !== 'tab:closed') return
      if (waiting.has(id) === waits) return
      if (waits) waiting.add(id)
      else waiting.delete(id)
      this.update()
    },
    /** A card came or went, or the person may see another chat now. A card is
     *  announced once: when it comes and nobody sees it. */
    update(): void {
      const cards = open().map(asked).filter((card) => card !== undefined)
      const keys = new Set(cards.map(({ key }) => key))
      for (const [key, { tabId, requestId }] of known) if (!keys.has(key)) {
        known.delete(key)
        closeNotice(tabId, requestId)
      }
      for (const { key, tabId, card: { requestId }, words } of cards) {
        const before = known.get(key)
        if (onScreen(tabId)) closeNotice(before?.tabId ?? tabId, requestId)
        if (before) continue
        known.set(key, { tabId, requestId })
        if (onScreen(tabId)) continue
        const [title, text] = words(`Tab «${nameOf(tabId)}»`)
        spawnToast({ kind: 'question', tabId, requestId, title, message: text.slice(0, 240), sticky: true })
      }
      // Visibility dismisses a toast. Only a decision dismisses the mark.
      const asking = new Set([...waiting, ...cards.map(({ tabId }) => tabId)])
      const changed = [...marked, ...asking].filter((tabId) => marked.has(tabId) !== asking.has(tabId))
      marked = asking
      for (const tabId of changed) {
        tabs.acts.markAsking(tabId, asking.has(tabId))
        tabs.hooks.onAsking?.(tabId, asking.has(tabId))
      }
    },
  }
}
