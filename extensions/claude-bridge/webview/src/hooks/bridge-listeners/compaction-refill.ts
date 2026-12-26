import { tabJsonlLive } from '../../signals/agents'
import { tabOwesHistory } from '../../signals/jsonl'
import { activeTabId } from '../../signals/tabs'
import type { ListenerPage } from './page'

// Post-compaction refill watchdog: first check after 2.5s, then 5s and 10s.
const POST_COMPACTION_REPLAY_DELAY_MS = 2500
const POST_COMPACTION_REPLAY_ATTEMPTS = 3

/** The server's replay of a new transcript (`readInitialContent`) aborts at its next
 *  `await` if `replayGen` bumps — a concurrent reconnect `replayAll()` or
 *  the NEXT compaction does exactly that. On a heavily-compacting session
 *  (50+ compactions + socket flaps) the replay can die mid-flight, leaving
 *  the chat PERMANENTLY EMPTY ("worked for a while, then everything
 *  vanished"). Watchdog: if entries haven't repopulated shortly, actively
 *  re-request the replay, targeting this tab (compactions fire on the
 *  session in use, and an untargeted replay re-pushes every open one).
 *  "Landed" means the conversation came back, not that the store is
 *  non-empty: the live tail writes bookkeeping rows within seconds of the
 *  switch, and those used to cancel the re-request (see tabOwesHistory).
 *  A few spaced attempts, because the re-requested replay can be superseded too. */
export function askUntilRefilled(bridge: ListenerPage['bridge'], tabId: string, over: () => boolean): void {
  const check = (attempt: number): void => {
    setTimeout(() => {
      if (over() || tabId !== activeTabId.value) return
      if (!tabOwesHistory(tabId)) return // conversation is back, or the refill completed
      if (tabJsonlLive.value.has(tabId)) return // replay completed empty-but-live (genuinely empty)
      try { bridge.requestJsonlReplay(tabId) } catch (err) {
        console.warn('[bridge] post-compaction replay watchdog failed', err)
      }
      if (attempt < POST_COMPACTION_REPLAY_ATTEMPTS) check(attempt + 1)
    }, POST_COMPACTION_REPLAY_DELAY_MS * 2 ** (attempt - 1))
  }
  check(1)
}
