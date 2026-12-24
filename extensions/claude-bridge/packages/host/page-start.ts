// The start of a page: it has lost everything, so its start reply names the chat
// it shows, and that chat's history, receipts and questions follow the reply.
import type { AttachedViews } from './attached-views'
import type { CatchUpParts } from './catch-up'
import type { StartState } from './shared/types'

type Replay = (tabId: string, mirrorPainted: boolean) => void

export interface StartingPage {
  page: ReturnType<AttachedViews['get']>
  /** Whether this host has the chat. */
  hasChat(tabId: string): boolean
  catchUp(parts: CatchUpParts): void
  /** The chat's own answer to the page's replay request (its history). `replay`
   *  is called once the page's local copy is painted. */
  requestReplay(tabId: string, replay?: (rest: Replay) => Replay): void
}

/** A chat that starts is told the tab it shows is already on its way: its
 *  history follows the reply at once, ahead of everything the page asks next
 *  (each request of a page waits for the one before it), or comes with the
 *  browser page's own mount snapshot. */
export function startReply(target: StartingPage, start: StartState): { result: StartState; after: () => void } {
  const chat = target.page?.role === 'chat'
  const tabId = (chat && start?.activeTabId) || undefined
  return {
    result: tabId ? { ...start, replayingTabId: tabId } : start,
    after: () => afterStart(target, tabId, chat),
  }
}

/** Right behind a start reply: the shown chat's history, then its receipts and
 *  the questions still waiting for an answer (its chat no longer asks for a
 *  replay of every tab). The other chats' receipts come with their history when
 *  they are shown. */
function afterStart({ page, hasChat, catchUp, requestReplay }: StartingPage, tabId: string | undefined, chat: boolean): void {
  // A page that keeps a window (the browser page) asks for its whole-page
  // snapshot as it mounts, and that snapshot carries the shown chat's window,
  // receipts and questions. Sending the window here as well delivered it
  // twice; the snapshot cleared the first copy, so the rows vanished and came
  // back, and the scroll jump grew the drawn window past its cap.
  if (page?.windowed) return
  const receipts = () => catchUp({ delivery: chat ? { shown: tabId ?? '' } : true })
  if (!tabId || !hasChat(tabId)) {
    if (tabId) requestReplay(tabId)
    receipts()
    return
  }
  // The history is read from disk first; the receipts wait until its local
  // copy is painted, or they would go out ahead of it. Then its rest.
  let caughtUp = false
  requestReplay(tabId, rest => (id, mirrorPainted) => {
    if (!caughtUp) {
      caughtUp = true
      receipts()
    }
    rest(id, mirrorPainted)
  })
}
