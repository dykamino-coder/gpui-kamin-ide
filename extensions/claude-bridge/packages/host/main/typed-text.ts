// What a person typed for a chat and what did not get there: keys the program kept
// for a page that never had them, or keys of a console whose connection was gone.
// It goes into the draft of the chat, where he sees it. Text only: no Enter and no
// other key is carried out later.
import { randomUUID } from 'node:crypto'
import type { NativeDrafts } from './ipc/drafts'

const LATER = 'What you typed for this chat could not be saved in its draft yet. It is tried again.'
/** Keys come one by one; those of one moment are one text. */
const TOGETHER_MS = 300
const AGAIN_MS = 2000

type Drafts = Pick<NativeDrafts, 'returnQueue' | 'returned'>

/** What the keys of a terminal add to a line: `\x7f` rubs out, a sequence adds nothing. */
export function written(before: string, keys: string): string {
  const sequence = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|O?[ -~])/g
  let line = Array.from(before)
  for (const key of keys.replace(sequence, '').replace(/\r\n?/g, '\n')) {
    if (key === '\x7f') line = line.slice(0, -1)
    else if (key >= ' ' || key === '\n' || key === '\t') line.push(key)
  }
  return line.join('')
}

export class TypedText {
  private readonly running = new Map<string, Promise<boolean>>()
  private readonly unsent = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly drafts: () => Drafts | undefined) {}

  /** True once it is in the draft. The same id is taken once, also after a new start. */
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

  /** The console of an open chat could not send these keys. */
  notSent(tabId: string, keys: string, open: () => boolean): void {
    const before = this.unsent.get(tabId)
    clearTimeout(before?.timer)
    const text = written(before?.text ?? '', keys)
    const timer = setTimeout(() => {
      this.unsent.delete(tabId)
      const line = text.replace(/\n+$/, '')
      if (line.trim()) void this.until(tabId, `console:${randomUUID()}`, line, open)
    }, TOGETHER_MS)
    this.unsent.set(tabId, { text, timer })
  }

  private async until(tabId: string, id: string, text: string, open: () => boolean): Promise<void> {
    while (open() && !await this.keep(tabId, id, text).catch(() => false))
      await new Promise(resolve => setTimeout(resolve, AGAIN_MS).unref?.())
  }
}