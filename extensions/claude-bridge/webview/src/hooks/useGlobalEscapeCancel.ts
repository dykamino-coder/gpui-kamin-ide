// Global ESC → cancel CLI turn + restore queued messages back to the
// textarea.
//
// Reality check: CLI's `handleCancel` (useCancelRequest.ts) runs on BOTH
// Escape and Ctrl+C through keybindings. It cancels active turn (priority
// 1) and otherwise pops the queue back into the CLI input (priority 2).
// PromptInput.tsx ALSO has its own `key.escape` handler that calls
// `popAllCommandsFromQueue` if any queued command is editable, regardless
// of active turn. So:
//   - Esc with active task: popAllCommandsFromQueue (PromptInput) fires →
//     CLI input rehydrated. Plus handleCancel cancels turn.
//   - Esc on idle: popQueue. CLI input rehydrated.
//   - Ctrl+C with active task: handleCancel priority 1 → cancel only,
//     CLI input pristine.
//   - Ctrl+C on idle (e.g. user double-presses, or CLI just finalized):
//     handleCancel priority 2 → popQueue. CLI input rehydrated.
//
// Escape means the same in the chat and in the console, for every engine:
// stop the turn, and every message the user queued that no engine has taken
// yet comes back to the draft exactly once. So:
//   1. Handle Esc outside native console input; the focused console owns its
//      own Escape (the server returns the queue for it, unless a CLI dialog or
//      picker takes that key).
//   2. escapeSession: the host returns what waits for a reconnect, the server
//      returns what it holds and stops the turn (abort + Ctrl+C).
//   3. Send \x15 (Ctrl+U) right after — Ink TextInput scrubs the current
//      line. Idempotent: if pristine, no-op; if popQueue rehydrated, clears.
//   4. Items already typed into the CLI's own queue (terminal fallback) come
//      back through the draft owner under their submission operation.

import { useEffect } from 'preact/hooks'
import type { KaminBridgeApi } from '../../shared/types'
import { activeTabId } from '../signals/tabs'
import { tabPromptReady } from '../signals/connection'
import { tabActivity } from '../signals/ui'
import { localQueue, clearLocalQueue } from '../signals/queue'
import { submissions } from '../signals/submissions'
import { returnToDraft } from '../lib/draft-owner'
import { abortStreamingForTab } from '../signals/jsonl'
import { showToast } from '../signals/toasts'
import { retainEscapeRouter, routeEscape } from '../lib/escape-router'

export function useGlobalEscapeCancel(bridge: KaminBridgeApi): void {
  useEffect(() => {
    const releaseRouter = retainEscapeRouter()
    function handleKeyDown(e: KeyboardEvent): void {
      routeEscape(e, () => cancel())
    }
    function cancel(): boolean {
      const tabId = activeTabId.value
      if (!tabId) return false
      const active = document.activeElement as HTMLElement | null
      const tag = active?.tagName
      const isPromptInput = active?.id === 'prompt-input'
      if (!isPromptInput && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return false

      const queued = localQueue.value.get(tabId) ?? []
      const sent = submissions.peek().get(tabId) ?? []
      const held = sent.some(item => item.state === 'queued')
      // The same pair the input bar reads: a ready prompt (a connection snapshot
      // sets it) does not end a turn the engine still reports as working.
      const isBusy = !(tabPromptReady.value.get(tabId) ?? true) || !!tabActivity.value.get(tabId)?.isWorking
      const shouldCancel = isBusy || queued.length > 0 || held
      if (!shouldCancel) return false

      // Freeze the chat's streamed answer, then stop the turn for real and take
      // back what the session still holds: it returns each such message as a
      // refusal, which its sending view puts back into the draft once.
      abortStreamingForTab(tabId)
      // Host хранит сброс именно восстановленных строк для других страниц/reload.
      bridge.escapeSession(tabId, queued.filter(item => item.hostOwned).map(item => item.id))
      // Scrub CLI input line a tick later — covers the popQueue rehydrate
      // path (handleCancel priority 2 / Esc-driven popAllCommandsFromQueue
      // when the runner already finalized). Ctrl+U is Ink TextInput's
      // standard "clear-line" binding and is a safe no-op on empty input.
      setTimeout(() => bridge.sendInput(tabId, '\x15'), 30)

      if (queued.length === 0) return true

      // Messages typed into the CLI's own queue (terminal fallback): the CLI
      // put them back into its input line, scrubbed above; they come back here
      // through the same draft operation a refusal of that id would use.
      for (const item of queued) {
        const draft = sent.find(other => other.id === item.id)?.draft
        returnToDraft(tabId, `submission:${item.id}:restore`, draft ?? { text: item.content, attachments: [] })
      }
      clearLocalQueue(tabId)

      showToast({
        type: 'info',
        title: 'Queue restored',
        message: `${queued.length} message${queued.length === 1 ? '' : 's'} moved back to input`,
        duration: 2500,
      })
      return true
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => { document.removeEventListener('keydown', handleKeyDown); releaseRouter() }
  }, [])
}
