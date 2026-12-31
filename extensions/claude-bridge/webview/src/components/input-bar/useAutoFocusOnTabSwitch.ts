// Auto-focus the prompt textarea once per tab as soon as it's ready.

//
// Triggers on tab creation (new tab + ready) and tab activation (switch +
// ready). Tab remembers its auto-focused state — if user clicks xterm we
// don't steal focus back on subsequent re-renders. State for the tab
// (promptReady, mcpLoading, etc.) may not have propagated yet when the
// switch event fires, so we retry across [0, 80, 200, 500] ms and bail on
// first non-disabled focusable textarea. The intent belongs to that one switch:
// once the user focuses something else, presses on another control, or leaves
// this document (another panel), the pending attempts are dropped — a late
// retry must not pull their keystrokes into the chat.

import { useEffect, useRef } from 'preact/hooks'
import { chatWriter } from '../../lib/chat-focus'
import { activeTabId } from '../../signals/tabs'

export function useAutoFocusOnTabSwitch(
  tabId: string | undefined,
  textareaRef: { current: HTMLTextAreaElement | null },
): void {
  const lastAutoFocusedTabRef = useRef<string | null>(null)

  useEffect(() => {
    if (!tabId) return
    if (lastAutoFocusedTabRef.current === tabId) return
    const targetTab = tabId
    const delays = [0, 80, 200, 500]
    const timers: ReturnType<typeof setTimeout>[] = []
    const doc = textareaRef.current?.ownerDocument ?? document
    const view = doc.defaultView
    const stop = (): void => {
      for (const t of timers) clearTimeout(t)
      timers.length = 0
      doc.removeEventListener('focusin', onFocusIn, true)
      doc.removeEventListener('pointerdown', onPointerDown, true)
      view?.removeEventListener('blur', stop)
    }
    // The user's own choice of another control ends the intent.
    function onFocusIn(e: Event): void { if (e.target !== textareaRef.current) stop() }
    function onPointerDown(e: Event): void { if (e.target !== textareaRef.current) stop() }
    doc.addEventListener('focusin', onFocusIn, true)
    doc.addEventListener('pointerdown', onPointerDown, true)
    view?.addEventListener('blur', stop)
    for (const d of delays) {
      timers.push(setTimeout(() => {
        if (activeTabId.value !== targetTab) return
        if (lastAutoFocusedTabRef.current === targetTab) return
        const el = textareaRef.current
        if (!el || el.disabled) return
        lastAutoFocusedTabRef.current = targetTab
        stop()
        if (doc.querySelector('[aria-modal="true"]')) return
        const writer = chatWriter() ?? el
        writer.focus()
      }, d))
    }
    return stop
  }, [tabId])
}
