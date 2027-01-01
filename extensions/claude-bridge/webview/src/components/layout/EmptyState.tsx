// Empty-state main panel. In KaminIDE session creation lives in the HOST
// sidebar — the chat pane must NEVER show its own "Open Claude Bridge / New
// session" welcome (user demand, repeated): with no bound tab it shows the
// restoring cue while init is in flight and a plain quiet surface otherwise.

import type { JSX } from 'preact'
import { useLoading } from '../../lib/chat-stands'
import { QUIET_MS } from '../../lib/wait-clock'
import { WaitingCue } from '../common/WaitingCue'
import { Button } from '../ui/Button'

/** Start-up did not finish: the sessions were not loaded, which is not the same
 *  as having none. Says which step failed and offers to try again. */
export function StartupFailure({ stage, reason, onRetry }: { stage: string; reason: string; onRetry: () => void }): JSX.Element {
  return (
    <div role="alert" style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:16px;color:var(--text-muted);">
      <i class="fas fa-triangle-exclamation" style="font-size:28px" aria-hidden="true" />
      <span style="font-size:var(--fs-md);font-weight:500">Sessions not loaded</span>
      <span style="color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;max-width:320px;line-height:1.5">
        {reason} ({stage})
      </span>
      <Button variant="secondary" icon="fa-rotate" onClick={onRetry}>Retry</Button>
    </div>
  )
}
/** Once it began to appear it stays for a moment: how long the next screen waits. */
export function waitingTextLeft(now = performance.now()): number {
  return now > QUIET_MS && now < 2 * QUIET_MS ? 2 * QUIET_MS - now : 0
}

/** Shown while `useInit` is still restoring the open chats. It is the first part
 *  of the wait for the conversation: the sign stands where that one stands,
 *  between the head and the input that are still to come. */
export function RestoringContent({ console }: { console?: boolean }): JSX.Element {
  useLoading()
  return (
    <div style={`flex:1;display:flex;flex-direction:column;box-sizing:border-box;${console ? '' : 'padding-bottom:var(--wait-foot)'}`}>
      <WaitingCue compact={console} since={0} title={console ? 'Connecting to session…' : 'Loading conversation…'} />
    </div>
  )
}
/** No bound tab and init finished: a quiet empty surface. No branding, no
 *  buttons — the host sidebar owns session creation. */
export function NoSessionEmptyContent(): JSX.Element {
  return <div style="flex:1" />
}
