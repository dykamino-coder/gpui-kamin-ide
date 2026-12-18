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
  // These renderers already describe their content. The enclosing steps fold
  // supplies disclosure; another summary repeats the status and leaks subtypes.
  if (entry.isCompactSummary) return <div class="service-entry"><CompactSummaryEntry entry={entry} /></div>
  if (entry.type === 'system') return <div class="service-entry"><SystemEntry entry={entry} /></div>
  if (kind === 'teammate') return <div class="service-entry"><TeammateEntry entry={entry} /></div>
  const content = conversationContent(entry)
  const text = userText(content).trim() || JSON.stringify(entry.attachment ?? content ?? entry, null, 2)
  return <div class="service-entry"><pre>{text}</pre></div>
}
