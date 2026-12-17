// In KaminIDE a chat is its session in the strip. The session outlives every
// tab that shows it (tabs get new ids at each start), so a draft is filed
// under the session; a tab no session owns yet is its own chat until bound.
import { createHash } from 'crypto'
import * as kaminide from 'kaminide'
import type { DraftChats } from '@kamin/bridge-host/main/ipc/drafts'
import type { TabManager } from '@kamin/bridge-host/main/tab-manager'

/** A store name for the session's chat: fixed length, valid whatever the id. */
export const sessionDraftKey = (sessionId: string): string =>
  `session-${createHash('sha256').update(sessionId).digest('hex').slice(0, 40)}`

export function sessionDraftChats(tabToSession: ReadonlyMap<string, string>, tm: TabManager): DraftChats {
  return {
    key: (tabId) => {
      const session = tabToSession.get(tabId)
      return session === undefined ? tabId : sessionDraftKey(session)
    },
    // A chat lives while its session does, open in a tab or not.
    live: () => [
      ...kaminide.sessions.all.map((session) => sessionDraftKey(session.id)),
      ...tm
        .listTabs()
        .filter((tab) => !tabToSession.has(tab.id))
        .map((tab) => tab.id),
    ],
  }
}
