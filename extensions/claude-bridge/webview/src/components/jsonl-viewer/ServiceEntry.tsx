import type { JsonlEntryData } from '../../types/jsonl'
import { feedKind } from '@kamin/bridge-client/chat-view'
import { NoticeLine } from './NoticeLine'
import { SystemEntry } from './SystemEntry'
import { TeammateEntry } from './TeammateEntry'
import { CompactSummaryEntry } from './CompactSummaryEntry'
import './service-entry.css'

/** Service deliveries never borrow the human bubble or author chrome. */
export function ServiceEntry({ entry }: { entry: JsonlEntryData }) {
  const kind = feedKind(entry)
  // These renderers already describe their content. The enclosing steps fold
  // supplies disclosure; another summary repeats the status and leaks subtypes.
  if (entry.isCompactSummary) return <div class="service-entry"><CompactSummaryEntry entry={entry} /></div>
  if (kind === 'teammate') return <div class="service-entry"><TeammateEntry entry={entry} /></div>
  if (entry.type === 'system') return <div class="service-entry"><SystemEntry entry={entry} /></div>
  return <div class="service-entry"><NoticeLine entry={entry} /></div>
}
