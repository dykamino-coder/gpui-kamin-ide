import { isConversationMessage, type ConversationRecord } from './conversation-records.js'

/** A raw transcript can contain several records for the same assistant answer. */
export class ConversationMessageCounter {
  private seen = new Set<string>()

  add(entry: ConversationRecord): number {
    if (!isConversationMessage(entry)) return 0
    const id = entry.type === 'assistant' ? entry.message?.id ?? entry.uuid : entry.uuid
    const key = id ? `${entry.type}:${id}` : undefined
    if (key && this.seen.has(key)) return 0
    if (key) this.seen.add(key)
    return 1
  }

  checkpoint(): string[] {
    return [...this.seen]
  }

  static resume(keys: string[]): ConversationMessageCounter {
    const counter = new ConversationMessageCounter()
    counter.seen = new Set(keys)
    return counter
  }

  clone(): ConversationMessageCounter {
    const copy = new ConversationMessageCounter()
    copy.seen = new Set(this.seen)
    return copy
  }
}

export function countConversationMessages(entries: readonly ConversationRecord[]): number {
  const counter = new ConversationMessageCounter()
  return entries.reduce((total, entry) => total + counter.add(entry), 0)
}
