import { isConversationMessage, type ConversationRecord } from './conversation-records.js'
export { isConversationMessage } from './conversation-records.js'

/** Counts exactly the human prompts and main-agent prose kept outside step folds. */
interface Row extends ConversationRecord {
  uuid?: string
  message?: { id?: string; content?: unknown }
}

/** A raw transcript can contain several records for the same assistant answer. */
export class ConversationMessageCounter {
  private seen = new Set<string>()

  add(entry: Row): number {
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

export function countConversationMessages(entries: readonly Row[]): number {
  const counter = new ConversationMessageCounter()
  return entries.reduce((total, entry) => total + counter.add(entry), 0)
}
