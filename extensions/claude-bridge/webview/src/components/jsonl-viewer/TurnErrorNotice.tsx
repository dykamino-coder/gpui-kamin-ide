import { Button } from '../ui/Button'
import { useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { plainNotice, turnEndNotice, type TurnEndAction } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../../types/jsonl'
import { useBridge } from '../../hooks/useBridge'
import { chatMovedOn, offeredRetry, retryTurn } from '../../lib/turn-retry'
import { dashboardUrl } from '../../signals/agent'
import { activeTabId } from '../../signals/tabs'
import { modelMenuRequest } from '../../signals/ui'
import { JsonlTimestamp } from './JsonlTimestamp'
import './turn-error.css'

const ACTION_LABEL: Record<TurnEndAction, string> = {
  'switch-model': 'Switch model',
  'sign-in': 'Sign in',
  retry: 'Send a message to try again.',
}

/** "resets 3:04 PM" from the engine's own words; an instant from an older
 *  Claude message is shown in the person's local time. */
function resetText(resets: string): string {
  const at = /^\d{4}-\d\d-\d\dT/.test(resets) ? new Date(resets) : null
  return `Resets ${at ? at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : resets}`
}

export function ErrorDetails({ text }: { text: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="compact" class="turn-error-action" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide details' : 'Details'}
      </Button>
      {open && <span class="turn-error-next">{text}</span>}
    </>
  )
}

/** A turn the engine ended on an error, as one notice at the end of the turn,
 *  the same for every engine (client view/turn-end-notice.ts): the engine's own
 *  words, "Usage limit" in front when the quota is spent, when it resets if
 *  the engine says so, and what the app offers next. */
export function TurnErrorNotice({ entry, text }: { entry: JsonlEntryData; text: string }): JSX.Element {
  const bridge = useBridge()
  const notice = turnEndNotice(entry)
  const raw = notice?.text || text
  const message = plainNotice(raw, 'The request failed')
  const details = notice?.details ?? (raw !== message ? raw : '')
  const kind = notice?.kind
  const limit = kind === 'rate_limit'
  const action = notice?.action ?? 'retry'
  const tabId = activeTabId.value
  const retry = action === 'retry' ? offeredRetry(tabId, entry) : null
  // Once the chat has moved on the offer is not seen, but keeps its place: the
  // lines above it would jump under the eyes of the person who writes.
  const offer = retry ? 'button' : action === 'retry' && !chatMovedOn(tabId, entry) ? 'line' : null
  const stood = useRef(offer)
  if (offer) stood.current = offer
  const past = offer ? '' : ' turn-error-past'
  function act(): void {
    if (action === 'switch-model') modelMenuRequest.value = { at: Date.now() }
    else if (action === 'sign-in')
      void bridge.getConfig()
        .then(cfg => { if (cfg?.serverUrl) return bridge.openExternal(dashboardUrl(cfg.serverUrl)) })
        .catch(() => { /* no server configured: nothing to open */ })
  }
  return (
    <div class={`jsonl-entry turn-error${limit ? ' turn-error-limit' : ''}`} data-error-kind={kind} data-action={action} role="status">
      <i class={`fas ${limit ? 'fa-clock' : 'fa-triangle-exclamation'} turn-error-mark`} aria-hidden="true" />
      <span class="turn-error-body">
        {limit && <span class="turn-error-title">Usage limit</span>}
        <span class="turn-error-text">{message}</span>
        {notice?.resets && <span class="turn-error-reset">{resetText(notice.resets)}</span>}
        {action === 'retry'
          ? stood.current === 'button'
            ? <Button size="compact" class={`turn-error-action${past}`} disabled={!offer} onClick={() => tabId && retryTurn(bridge, tabId, entry)}
                title="Send the message again. Commands this turn already ran may run a second time.">Retry</Button>
            : stood.current && <span class={`turn-error-next${past}`}>{ACTION_LABEL.retry}</span>
          : <Button size="compact" class="turn-error-action" onClick={act}>{ACTION_LABEL[action]}</Button>}
        {details && <ErrorDetails key={entry.uuid} text={details} />}
      </span>
      {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
    </div>
  )
}
