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
