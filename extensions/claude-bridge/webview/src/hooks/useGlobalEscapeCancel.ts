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
//   5. In the card of a question or a plan the key also leaves the question,
//      as in the console; what was typed there comes back to the draft.
//   6. A connector's form is the one card the console leaves without a stop:
//      the connector gets `cancel` and the turn goes on. So here, from the
//      form and from the chat's input; the next Escape stops the turn.

import { useEffect } from 'preact/hooks'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { activeTabId } from '../signals/tabs'
import { turnBusy } from '../lib/turn-busy'
import { cliPanelHeld } from '../lib/cli-panel'
import { localQueue, clearLocalQueue } from '../signals/queue'
import { submissions } from '../signals/submissions'
import { stopAsked } from '../signals/unheard-stop'
import { returnToDraft } from '../lib/draft-owner'
import { settlingSends, takeBackSends } from '../lib/unanswered-sends'
import { inputDraftPort } from '../lib/input-draft-port'
import { wholeDraft } from '@kamin/bridge-client/composer'
import { abortStreamingForTab } from '../signals/jsonl'
import { formInFront, questionLeave } from '../lib/question-leave'
import { showToast } from '../signals/toasts'
import { retainEscapeRouter, routeEscape } from '../lib/escape-router'
import { errorText, ownErrors } from '../lib/own-errors'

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
      const held = tag === 'SELECT' ? undefined : questionLeave(active)
      const isPromptInput = active?.id === 'prompt-input'
      if (!isPromptInput && !held && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return false
      const card = held ?? formInFront(tabId)
      const stopped = !card?.goesOn && stop(tabId)
      if (!card) return stopped
      // After the stop: the answer to a call that is over starts no more work.
      card.leave()
      document.getElementById('prompt-input')?.focus()
      return true
    }
    function stop(tabId: string): boolean {
      const queued = localQueue.value.get(tabId) ?? []
      const sent = submissions.peek().get(tabId) ?? []
      const held = sent.some(item => item.state === 'queued')
      // Exactly what the Stop button shows: a ready prompt does not end a turn
      // the engine still reports as working, and a reloaded page that has not
      // heard readiness yet still stops the running turn.
      const isBusy = turnBusy(tabId)
      const panel = cliPanelHeld(tabId)
      const shouldCancel = isBusy || queued.length > 0 || held || settlingSends(tabId)
      if (!shouldCancel) return false

      // Freeze the chat's streamed answer, then stop the turn for real and take
      // back what the session still holds: it returns each such message as a
      // refusal, which its sending view puts back into the draft once.
      abortStreamingForTab(tabId)
      const ids = queued.filter(item => item.hostOwned).map(item => item.id)
      const hostRestore = ids.length > 0 && ids.length === queued.length && !!inputDraftPort()
      takeBackSends(tabId)
      stopAsked(tabId)
      if (hostRestore) bridge.escapeSession(tabId, ids, 'restore')
      else bridge.escapeSession(tabId, ids)
      // Scrub CLI input line a tick later — covers the popQueue rehydrate
      // path (handleCancel priority 2 / Esc-driven popAllCommandsFromQueue
      // when the runner already finalized). Ctrl+U is Ink TextInput's
      // standard "clear-line" binding and is a safe no-op on empty input.
      // A panel closes on Escape alone: the CLI reads Escape and Ctrl+U this
      // close together as one key, Alt+Ctrl+U, and the panel stays open.
      if (!panel) setTimeout(() => bridge.sendInput(tabId, '\x15'), 30)

      if (!queued.length || hostRestore) return true

      // Messages typed into the CLI's own queue (terminal fallback): the CLI
      // put them back into its input line, scrubbed above; they come back here
      // through the same draft operation a refusal of that id would use.
      // A reloaded view holds only a preview of a long message: the whole comes
      // from the host, in queue order; a part never replaces it.
      let why = ''
      const host = { submissionDraft: (tab: string, id: string) => ownErrors(bridge).submissionDraft(tab, id)
        .catch((error: unknown) => { why = `: ${errorText(error)}`; throw error }) }
      void Promise.all(queued.map(item => wholeDraft(host, tabId, sent.find(other => other.id === item.id) ?? { id: item.id, text: item.content })))
        .then(drafts => drafts.forEach((draft, i) => {
          if (draft) returnToDraft(tabId, `submission:${queued[i]!.id}:restore`, draft)
          else showToast({ type: 'error', title: 'Queue restored',
            message: `A long queued message could not be taken back whole from the host and is not in the input${why}` })
        }))
      clearLocalQueue(tabId)
      return true
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => { document.removeEventListener('keydown', handleKeyDown); releaseRouter() }
  }, [])
}
