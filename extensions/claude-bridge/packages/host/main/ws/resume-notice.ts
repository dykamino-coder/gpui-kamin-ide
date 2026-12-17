// The notice that offers a tab the way out of a failing resume, instead of
// silently rebinding it (INC-2026-0070). Non-blocking: auto-reconnect (unless
// parked) keeps resuming meanwhile. Owned by the tab's resume episode: it
// closes when the resume succeeds, when the user decides in the tab, or with the tab.
import type { IdentityChoice } from '@kamin/bridge-client/host'
import { closeOwnedNotices, showOwnedNotice, tabConditionOwner } from '../notifications/toast-window'

const NEW = 'Start new conversation'
const RETRY = 'Retry'

const owner = (tabId: string) => tabConditionOwner(tabId, 'resume')

export function offerResumeChoice(
  tabId: string,
  reason: IdentityChoice,
  choose: { startNew(): void; retry(): void },
): void {
  const message =
    reason === 'rapid-exit'
      ? 'Resuming this conversation keeps failing. The tab stays linked to it; reconnect is paused until you choose.'
      : 'Still trying to resume this conversation after a server restart. The tab stays linked to it.'
  let shown: Thenable<string | undefined> | undefined
  try {
    shown = showOwnedNotice(owner(tabId), 'warning', message, reason === 'establish' ? [NEW] : [NEW, RETRY])
  } catch {
    shown = undefined
  }
  void Promise.resolve(shown).then(
    (choice) => {
      if (choice === NEW) choose.startNew()
      else if (choice === RETRY) choose.retry()
    },
    () => {
      /* notice dismissed */
    },
  )
}

export function closeResumeChoice(tabId: string): void {
  closeOwnedNotices(owner(tabId))
}
