import { PendingHistory } from './pending-history.js'

type Entry = {
  type: string
  uuid?: string
  _ord?: number
  message?: { id?: string; role?: string; content?: unknown }
}
type Reason = 'uuid-dup' | 'ord-dup' | 'pos-dup' | 'orphan-stub-empty' | 'orphan-stub-superseded'

/** Never stringify tool inputs or retain a full response through a V8 string slice. */
export function diagnosticPreview(content: unknown): string {
  const text = Array.isArray(content) ? content.find(block => block?.type === 'text')?.text : content
  if (typeof text !== 'string') return ''
  if (text.length <= 80) return text
  const end = /[\uD800-\uDBFF]/.test(text[79]!) ? 79 : 80
  return [text.slice(0, 1), text.slice(1, end)].join('')
}

export function diagnosticRow(entry: Entry) {
  return {
    uuid: entry.uuid,
    ord: entry._ord,
    msgId: entry.message?.id,
    type: entry.type,
    role: entry.message?.role,
    preview: diagnosticPreview(entry.message?.content),
  }
}

type Drop = ReturnType<typeof diagnosticRow> & { t: number; reason: Reason }

/** Drop evidence belongs to the same transcript generation as the visible rows. */
export class TranscriptDiagnostics {
  private readonly histories = new Map<string, PendingHistory<Drop>>()

  record(tabId: string, reason: Reason, entry: Entry): void {
    let history = this.histories.get(tabId)
    if (!history) this.histories.set(tabId, history = new PendingHistory(400))
    history.push({ t: Date.now(), reason, ...diagnosticRow(entry) })
  }

  snapshot(tabId: string): readonly Drop[] {
    return this.histories.get(tabId)?.ordered() ?? []
  }

  clear(tabId: string): void {
    this.histories.delete(tabId)
  }
}
