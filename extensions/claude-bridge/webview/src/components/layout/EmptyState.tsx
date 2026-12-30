// Empty-state main panel. In KaminIDE session creation lives in the HOST
// sidebar — the chat pane must NEVER show its own "Open Claude Bridge / New
// session" welcome (user demand, repeated): with no bound tab it shows the
// restoring cue while init is in flight and a plain quiet surface otherwise.

import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { useLoading } from '../../lib/chat-stands'
import { LoadingCue } from '../common/LoadingCue'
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
/** A start that is over sooner shows no waiting text at all: it would only flash. */
const QUIET_START_MS = 400
/** Once it began to appear it stays for a moment: how long the next screen waits. */
export function waitingTextLeft(now = performance.now()): number {
  return now > QUIET_START_MS && now < 2 * QUIET_START_MS ? 2 * QUIET_START_MS - now : 0
}

/** Shown in the main panel while `useInit` is still restoring persisted tabs —
 *  a returning user whose session is still loading sees "Restoring…" instead of
 *  an empty pane, so they don't think the chat is gone. */
export function RestoringContent(): JSX.Element {
  useLoading()
  // Counted from the start of the page, so that two of them in turn are one.
  const [delay] = useState(() => Math.round(QUIET_START_MS - performance.now()))
  return (
    <div style={`flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;color:var(--text-disabled);animation:kamin-appear var(--motion-normal) ${delay}ms both`}>
      <style>{'@keyframes kamin-appear { from { opacity:0 } }'}</style>
      <LoadingCue title="Restoring your session…" />
    </div>
  )
}

/** No bound tab and init finished: a quiet empty surface. No branding, no
 *  buttons — the host sidebar owns session creation. */
export function NoSessionEmptyContent(): JSX.Element {
  return <div style="flex:1" />
}
