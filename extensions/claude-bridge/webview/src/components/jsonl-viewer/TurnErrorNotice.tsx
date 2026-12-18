import type { JSX } from 'preact'
import type { JsonlEntryData } from '../../types/jsonl'
import { JsonlTimestamp } from './JsonlTimestamp'
import { Button } from '../ui/Button'
import './turn-error.css'

/** The error kind of a row, in Claude's vocabulary (`rate_limit`, …): Claude
 *  writes it on its API-error message, Bridge on every engine's error row. */
function errorKind(entry: JsonlEntryData): string | undefined {
  return typeof entry.error === 'string' ? entry.error : undefined
}

/** A turn the engine ended on an error, as one notice: the engine's own words,
 *  and "Usage limit" in front when the account's quota is spent. The same for
 *  every engine; the chat around it stays readable. */
export function TurnErrorNotice({ entry, text }: { entry: JsonlEntryData; text: string }): JSX.Element {
  const kind = errorKind(entry)
  const limit = kind === 'rate_limit'
  const restarted = entry.subtype === 'turn_interrupted' &&
    (entry as JsonlEntryData & { reason?: string }).reason === 'server_restart'
  return (
    <div class={`jsonl-entry turn-error${limit ? ' turn-error-limit' : ''}`} data-error-kind={kind} role="status">
      <i class={`fas ${limit ? 'fa-clock' : 'fa-triangle-exclamation'} turn-error-mark`} aria-hidden="true" />
      <span class="turn-error-body">
        {limit && <span class="turn-error-title">Usage limit</span>}
        <span class="turn-error-text">{text}</span>
      </span>
      {restarted && <Button variant="ghost" onClick={() => document.getElementById('prompt-input')?.focus()}>Continue conversation</Button>}
      {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
    </div>
  )
}
