import type { JSX } from 'preact'
import type { JsonlEntryData } from '../../types/jsonl'
import { conversationContent } from '@kamin/bridge-contracts/conversation-records'
import { delivery, plainNotice } from '@kamin/bridge-client/chat-view'
import { userText } from '@kamin/bridge-contracts/transcript-roles'
import { extractTeammateMessages } from './cli-xml'
import { TeammateMessageCard } from './CliXmlContent'
import { JsonlTimestamp } from './JsonlTimestamp'

export function TeammateEntry({ entry }: { entry: JsonlEntryData }): JSX.Element {
  const text = userText(conversationContent(entry))
  // A report may quote any service tag; only its own envelope is markup here.
  const note = delivery(entry)
  const messages = note?.peer ? [{ id: note.peer, body: note.body }] : extractTeammateMessages(text)
  const sender = ((entry as { origin?: unknown }).origin ?? entry.attachment?.origin) as { name?: string; from?: string } | undefined

  return (
    <div class="jsonl-entry jsonl-entry-teammate">
      <div class="entry-role" style="font-size:var(--fs-sm);color:var(--text-secondary);margin-bottom:4px;display:flex;align-items:center;gap:6px">
        <i class="fas fa-users" style="font-size:13px" />
        {' '}Teammate
        {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
      </div>
      {messages.map((m, i) => <TeammateMessageCard key={i} {...m} />)}
      {messages.length === 0 && (sender?.name || sender?.from
        ? <TeammateMessageCard id={sender.name || sender.from!} body={text} />
        : <span>{plainNotice(text, 'Teammate update')}</span>)}
    </div>
  )
}
