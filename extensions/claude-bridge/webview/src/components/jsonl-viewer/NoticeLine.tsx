//! Служебное событие без карточки автора. Исходник монтируется только по явному запросу.
import { useState } from 'preact/hooks'
import { serviceFailure, serviceLabel } from '@kamin/bridge-client/chat-view'
import { Button } from '../ui/Button'
import type { JsonlEntryData } from '../../types/jsonl'

export function NoticeLine({ entry }: { entry: JsonlEntryData }) {
  const [open, setOpen] = useState(false)
  const label = serviceLabel(entry)
  const failed = serviceFailure(entry)
  const details = entry.content !== label || !!entry.attachment
  return (
    <div class="service-data">
      <div class={'service-line' + (failed ? ' turn-steps-failed' : '')}>
        <i class={failed ? 'fas fa-triangle-exclamation' : 'fas fa-circle-info'} aria-hidden="true" />
        <span>{label}</span>
        {details && <Button size="bare" class="service-data-toggle" aria-expanded={open}
          onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</Button>}
      </div>
      {open && <pre>{JSON.stringify(entry.attachment ?? entry, null, 2)}</pre>}
    </div>
  )
}

// A blocked prompt can contain the person's unsent text. Never expose the
// command that blocked it. For service warnings one click opens the original.
export function warningLine(label: string, original?: string) {
  const warning = <>
    <i class="fas fa-triangle-exclamation" role="img" aria-label="Warning" />
    <span>{label}</span>
  </>
  return (
    <div class="service-data service-warning">
      {original && original !== label ? (
        <details>
          <summary class="service-line service-data-toggle">{warning}<i class="fas fa-chevron-right" aria-hidden="true" /></summary>
          <pre>{original}</pre>
        </details>
      ) : <div class="service-line">{warning}</div>}
    </div>
  )
}
