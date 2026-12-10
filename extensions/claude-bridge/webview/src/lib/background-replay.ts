// The chat's first screen needs only the tab it shows; its viewer asks that
// tab's history itself (useJsonlReplay). The other open tabs are asked once that
// first screen is up, each on its own, so their transcripts no longer travel
// ahead of it (an untargeted replay sent every open chat, ~1.8 MB for five).
import { effect } from '@preact/signals'
import { boundTabId } from '../signals/session-binding'
import { tabs } from '../signals/tabs'

export function replayOthersOnceShown(request: (tabId: string) => void): () => void {
  let done = false
  let dispose: (() => void) | undefined
  dispose = effect(() => {
    const shown = boundTabId.value
    if (done || !shown) return
    done = true
    for (const tab of tabs.peek()) if (tab.id !== shown) request(tab.id)
    dispose?.()
  })
  if (done) dispose()
  return () => dispose?.()
}
