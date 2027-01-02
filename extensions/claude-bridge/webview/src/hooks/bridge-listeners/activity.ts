import { effect } from '@preact/signals'
import { pauseStreamingForTab } from '../../signals/jsonl-streaming'
import { setGeneratingImage } from '../../signals/image-generation'
import { forgetCompaction } from '../../signals/compaction'
import { tabs, activeTabId } from '../../signals/tabs'
import { markOpen } from '../../signals/open-timeline'
import { tabPromptReady, lastSendAt } from '../../signals/connection'
import { notePendingPlugins, noteUnconfirmedWork, tabActivity, tabWaiting, tabWorking, setTabHibernation } from '../../signals/ui'
import { clearStreamRetry } from '../../signals/stream-retry'
import { noteCliLink } from '../../signals/cli-link'
import { stopAnswered, stopTold } from '../../signals/unheard-stop'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import type { ListenerPage } from './page'

// Hook-driven activity survives a reconnect. Falling back to terminal output can turn Stop into Send.
// Tabs whose CLI reports its own events: the guess by the console title is only cosmetic for them.
export const hookDrivenTabs = new Set<string>()
// A timer in case the Stop hook is lost.
const stuckIdleTimers = new Map<string, ReturnType<typeof setTimeout>>()
function cancelStuckIdle(tabId: string): void {
  const t = stuckIdleTimers.get(tabId)
  if (t) { clearTimeout(t); stuckIdleTimers.delete(tabId) }
}

/** Who says whether a tab works: the CLI's hooks, or its terminal output. */
export function createActivity({ promptDebounceTimers }: ListenerPage) {
  function cancelPrompt(tabId: string): void {
    const timer = promptDebounceTimers.current.get(tabId)
    if (timer !== undefined) clearTimeout(timer)
    promptDebounceTimers.current.delete(tabId)
  }

  function forgetActivitySource(tabId: string): void {
    hookDrivenTabs.delete(tabId)
    forgetCompaction(tabId)
    clearStreamRetry(tabId)
    cancelStuckIdle(tabId)
    cancelPrompt(tabId)
  }
  return { cancelPrompt, forgetActivitySource }
}
export type Activity = ReturnType<typeof createActivity>

export function listenToActivity({ bridge, promptDebounceTimers }: ListenerPage, { cancelPrompt }: Activity, hasTabSnapshot: () => boolean): () => void {
  const unsubSessionActivity = bridge.onSessionActivity((tabId: string, d) => {
    if (isClosedTab(tabId)) return
    if (hasTabSnapshot() && !tabs.peek().some(tab => tab.id === tabId) && activeTabId.peek() !== tabId) return
    setTabHibernation(tabId, d.hibernation === 'asleep' || d.hibernation === 'waking' ? d.hibernation : null)
    if (d.hibernation && tabWaiting.peek().get(tabId)) {
      const next = new Map(tabWaiting.peek())
      next.delete(tabId)
      tabWaiting.value = next
    }
    // The engine of a sleeping chat starts: nobody asked it anything yet, and a
    // message on its way says so itself (submissionInFlight).
    if (d.hibernation === 'waking') d = { ...d, isWorking: false, promptReady: d.promptReady ?? tabPromptReady.peek().get(tabId) ?? true }
    noteCliLink(tabId, d.cliLink)
    notePendingPlugins(tabId, d.pluginsPending)
    noteUnconfirmedWork(tabId, !!d.unconfirmed)
    if (typeof d.isWorking === 'boolean' && !d.unconfirmed) stopAnswered(tabId, d.isWorking)

    // Deterministic path — the CLI's own lifecycle hooks (UserPromptSubmit /
    // Stop / SessionStart / Notification). These beat the OSC-spinner + prompt-
    // glyph heuristics: set exactly the fields the event carried and mark the
    // tab hook-driven so the flappy fallback paths below stop fighting it.
    if (d.hookDriven) {
      cancelPrompt(tabId)
      hookDrivenTabs.add(tabId)
      if (d.isWorking === true) cancelStuckIdle(tabId)
      if (d.isWorking === false || d.waiting) clearStreamRetry(tabId)
      if (d.isWorking === false) {
        setGeneratingImage(tabId, false)
        if (!d.waiting) pauseStreamingForTab(tabId)
      }
      if (typeof d.isWorking === 'boolean' || typeof d.rawTitle === 'string') {
        const prev = tabActivity.peek().get(tabId)
        tabActivity.value = new Map(tabActivity.peek()).set(tabId, {
          rawTitle: typeof d.rawTitle === 'string' ? d.rawTitle : prev?.rawTitle ?? '',
          isWorking: typeof d.isWorking === 'boolean' ? d.isWorking : prev?.isWorking ?? false,
        })
      }
      if (typeof d.promptReady === 'boolean') {
        if (d.promptReady) markOpen(tabId, 'prompt-ready')
        const nr = new Map(tabPromptReady.value); nr.set(tabId, d.promptReady); tabPromptReady.value = nr
      }
      if (typeof d.waiting === 'boolean') {
        const nw = new Map(tabWaiting.value); nw.set(tabId, d.waiting); tabWaiting.value = nw
      }
      return
    }

    // OSC fallback — once a tab is hook-driven, only refresh the cosmetic
    // spinner text; never let flappy OSC working/promptReady override the hook.
    if (hookDrivenTabs.has(tabId)) {
      const prev = tabActivity.value.get(tabId)
      if (prev && typeof d.rawTitle === 'string' && d.rawTitle !== prev.rawTitle) {
        const na = new Map(tabActivity.value)
        na.set(tabId, { ...prev, rawTitle: d.rawTitle })
        tabActivity.value = na
      }
      // Stuck-working recovery (see stuckIdleTimers). OSC only ever reports
      // isWorking:false on a genuine idle glyph (✳/›), never mid-stream, so a
      // false while the hook state is still "working" means the Stop hook was
      // lost. Confirm the idle holds ~1.5s, then clear — a live spinner glyph
      // (isWorking:true) in that window cancels it.
      if (d.isWorking === true) cancelStuckIdle(tabId)
      else if (d.isWorking === false && prev?.isWorking && !stuckIdleTimers.has(tabId)) {
        const tabLastSend = lastSendAt.value.get(tabId) ?? 0
        if (Date.now() - tabLastSend < 500) return  // fresh-send echo, not idle
        stuckIdleTimers.set(tabId, setTimeout(() => {
          stuckIdleTimers.delete(tabId)
          const cur = tabActivity.value.get(tabId)
          if (!cur?.isWorking) return
          const na = new Map(tabActivity.value)
          clearStreamRetry(tabId)
          na.set(tabId, { ...cur, isWorking: false })
          tabActivity.value = na
          const nr = new Map(tabPromptReady.value); nr.set(tabId, true); tabPromptReady.value = nr
        }, 1500))
      }
      return
    }

    const next = new Map(tabActivity.value)
    next.set(tabId, { rawTitle: d.rawTitle ?? '', isWorking: !!d.isWorking })
    tabActivity.value = next

    // CLI went idle (OSC spinner dropped) — promptReady is a more reliable
    // source of truth than the \u276F debounce, which misses on chunk
    // splits and leaves the Stop button stuck.
    if (!d.isWorking) {
      clearStreamRetry(tabId)
      const tabLastSend = lastSendAt.value.get(tabId) ?? 0
      if (Date.now() - tabLastSend < 500) return  // guard against echo of a fresh send
      cancelPrompt(tabId)
      const nextReady = new Map(tabPromptReady.value)
      nextReady.set(tabId, true)
      tabPromptReady.value = nextReady
    }
  })

  const unsubSessionStop = bridge.onSessionStop?.((tabId: string, stop) => { if (!isClosedTab(tabId)) stopTold(tabId, stop) })

  // A view that was hidden hears that the chat is connected before it hears of its turn.
  const stopDoubting = effect(() => {
    for (const { id, status } of tabs.value) if (status !== 'connected' && tabWorking.peek().get(id)) noteUnconfirmedWork(id, true)
  })

  return () => {
    stopDoubting()
    unsubSessionActivity()
    unsubSessionStop?.()
    for (const id of promptDebounceTimers.current.keys()) cancelPrompt(id)
    stuckIdleTimers.forEach(clearTimeout)
    stuckIdleTimers.clear()
  }
}
