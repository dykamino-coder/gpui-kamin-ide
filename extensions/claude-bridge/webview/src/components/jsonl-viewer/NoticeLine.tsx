//! Служебное событие без карточки автора. Исходник монтируется только по явному запросу.
import { useState } from 'preact/hooks'
import { serviceFailure, serviceLabel } from '@kamin/bridge-client/chat-view'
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
        {details && <button type="button" class="service-data-toggle" aria-expanded={open}
          onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>}
      </div>
      {open && <pre>{JSON.stringify(entry.attachment ?? entry, null, 2)}</pre>}
    </div>
  )
}
