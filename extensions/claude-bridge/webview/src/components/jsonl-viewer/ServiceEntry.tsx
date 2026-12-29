import { Button } from '../ui/Button'
import { useState } from 'preact/hooks'
import type { JsonlEntryData } from '../../types/jsonl'
import { conversationContent, conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import { isServiceEnvelope, userText } from '@kamin/bridge-contracts/transcript-roles'
import { hasCliXmlTags } from './cli-xml'
import { CliXmlContent } from './CliXmlContent'
import { SystemEntry } from './SystemEntry'
import { TeammateEntry } from './TeammateEntry'
import { CompactSummaryEntry } from './CompactSummaryEntry'
import './service-entry.css'

/** Service deliveries never borrow the human bubble or author chrome. */
export function ServiceEntry({ entry }: { entry: JsonlEntryData }) {
  const kind = conversationRecordKind(entry)
  // These renderers already describe their content. The enclosing steps fold
  // supplies disclosure; another summary repeats the status and leaks subtypes.
  if (entry.isCompactSummary) return <div class="service-entry"><CompactSummaryEntry entry={entry} /></div>
  if (entry.type === 'system') return <div class="service-entry"><SystemEntry entry={entry} /></div>
  if (kind === 'teammate') return <div class="service-entry"><TeammateEntry entry={entry} /></div>
  const content = conversationContent(entry)
  const text = userText(content).trim()
  if (text) return <div class="service-entry">{hasCliXmlTags(text) || isServiceEnvelope(text) ? <CliXmlContent text={text} /> : <pre>{text}</pre>}</div>
  return <ServiceData entry={entry} data={entry.attachment ?? content ?? entry} />
}

/** A record with no text for a reader is one named line; its data opens on demand. */
function ServiceData({ entry, data }: { entry: JsonlEntryData; data: unknown }) {
  const [open, setOpen] = useState(false)
  const name = String(entry.attachment?.type ?? entry.type).replace(/[_-]+/g, ' ')
  return (
    <div class="service-entry service-data">
      <Button size="compact" variant="ghost" class="service-data-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <i class={`fas fa-chevron-${open ? 'down' : 'right'}`} aria-hidden="true" />
        {name.charAt(0).toUpperCase() + name.slice(1)}
      </Button>
      {open && <pre>{JSON.stringify(data, null, 2)}</pre>}
    </div>
  )
}
