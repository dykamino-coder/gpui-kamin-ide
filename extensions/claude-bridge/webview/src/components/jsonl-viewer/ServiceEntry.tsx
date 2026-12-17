import type { JsonlEntryData } from '../../types/jsonl'
import { conversationContent, conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import { userText } from '@kamin/bridge-contracts/transcript-roles'
import { SystemEntry } from './SystemEntry'
import { TeammateEntry } from './TeammateEntry'
import { CompactSummaryEntry } from './CompactSummaryEntry'
import './service-entry.css'

/** Service deliveries never borrow the human bubble or author chrome. */
export function ServiceEntry({ entry }: { entry: JsonlEntryData }) {
  const kind = conversationRecordKind(entry)
  const content = conversationContent(entry)
  const text = userText(content).trim() || JSON.stringify(entry.attachment ?? content ?? entry, null, 2)
  const label = kind === 'teammate' ? 'Teammate' : entry.attachment?.type || entry.subtype || 'System'
  const summary = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return <details class="service-entry">
    <summary><i class={`fas ${kind === 'teammate' ? 'fa-users' : 'fa-circle-info'}`} aria-hidden="true" />
      <span>{label}</span><span class="service-entry-preview">{summary}</span>
    </summary>
    {entry.isCompactSummary ? <CompactSummaryEntry entry={entry} />
      : entry.type === 'system' ? <SystemEntry entry={entry} />
        : kind === 'teammate' ? <TeammateEntry entry={entry} /> : <pre>{text}</pre>}
  </details>
}
