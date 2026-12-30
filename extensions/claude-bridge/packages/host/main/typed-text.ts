// What a person typed for a chat and left before its page had it. The program
// keeps it until it stands in the draft of that chat, and asks again when it
// hears nothing: the same text is taken once, also after a new start.
import type { NativeDrafts } from './ipc/drafts'

const LATER = 'What you typed for this chat could not be saved in its draft yet. It is tried again.'

export class TypedText {
  private readonly running = new Map<string, Promise<boolean>>()

  constructor(private readonly drafts: () => Pick<NativeDrafts, 'returnQueue' | 'returned'> | undefined) {}

  /** True once it is in the draft. */
  keep(tabId: string, id: string, text: string): Promise<boolean> {
    const running = this.running.get(id)
    if (running) return running
    const drafts = this.drafts()
    if (!drafts) return Promise.resolve(false)
    if (drafts.returned(tabId)?.lookup(id)) return Promise.resolve(true)
    const put = (async () => {
      try {
        return await drafts.returnQueue(tabId, [{ text, attachments: [] }], [id], true, LATER)
      } finally {
        this.running.delete(id)
      }
    })()
    this.running.set(id, put)
    return put
  }
}