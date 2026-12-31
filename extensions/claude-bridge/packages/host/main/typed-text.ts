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

type Drafts = Pick<NativeDrafts, 'returnQueue' | 'returned' | 'typedFor' | 'shownBy'>

/** Keys of a console on their way to its session. */
export interface ConsoleKeys {
  /** They did not get there. */
  notSent(): void
}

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

interface Unsent { chat: string; text: string; timer?: ReturnType<typeof setTimeout> }

export class TypedText {
  private readonly running = new Map<string, Promise<boolean>>()
  /** By the chat, which outlives its tab. */
  private readonly unsent = new Map<string, Unsent>()
  private readonly saving = new Set<Promise<void>>()
  private static readonly all = new Set<TypedText>()
  /** Keys that wait for an earlier message of their chat. */
  private static readonly waiting = new Set<Promise<unknown>>()

  constructor(private readonly drafts: () => Drafts | undefined) {
    TypedText.all.add(this)
  }

  /** Nothing typed is only in memory: asked before the program closes. */
  static async kept(): Promise<boolean> {
    const all = [...TypedText.all]
    const late = new Promise(resolve => setTimeout(resolve, TOGETHER_MS))
    await Promise.race([Promise.all(TypedText.waiting), late])
    for (const typed of all) for (const chat of [...typed.unsent.keys()]) typed.save(chat)
    const saving = all.flatMap(typed => [...typed.saving])
    // One try each. The one that fails goes on trying, and says no here.
    await Promise.race([Promise.all(saving), late])
    return !TypedText.waiting.size && all.every(typed => !typed.saving.size && !typed.unsent.size)
  }

  /** `chat`: its tab, or the name its draft is filed under while it has none.
   * True once it is in the draft. The same id is taken once, also after a new start. */
  keep(chat: string, id: string, text: string): Promise<boolean> {
    const running = this.running.get(id)
    if (running) return running
    const drafts = this.drafts()
    if (!drafts) return Promise.resolve(false)
    if (drafts.returned(chat)?.lookup(id)) return Promise.resolve(true)
    const put = (async () => {
      try {
        return await drafts.returnQueue(chat, [{ text, attachments: [] }], [id], true, LATER)
      } finally {
        this.running.delete(id)
      }
    })()
    this.running.set(id, put)
    return put
  }

  /** Keys for the console of this tab. They may have to wait, and the tab may close
   * or get another chat meanwhile: whose they are is known now. */
  coming(tab: string, keys: string, go: (keys: ConsoleKeys) => void | Promise<void>): void | Promise<void> {
    const chat = this.drafts()?.typedFor(tab) ?? tab
    const going = go({ notSent: () => this.notSent(chat, keys) })
    if (!going || !written('', keys).trim()) return going
    const gone = going.catch(() => {}).then(() => { TypedText.waiting.delete(gone) })
    TypedText.waiting.add(gone)
    return going
  }

  /** The console of the chat could not send these keys. `of`: its tab, or itself. */
  notSent(of: string, keys: string): void {
    const chat = this.drafts()?.typedFor(of) ?? of
    const before = this.unsent.get(chat)
    clearTimeout(before?.timer)
    const text = written(before?.text ?? '', keys)
    this.unsent.set(chat, { chat, text, timer: setTimeout(() => this.save(chat), TOGETHER_MS) })
  }

  private save(chat: string): void {
    const unsent = this.unsent.get(chat)
    this.unsent.delete(chat)
    clearTimeout(unsent?.timer)
    const line = unsent?.text.replace(/\n+$/, '')
    if (!unsent || !line?.trim()) return
    const saving = this.until(unsent, `console:${randomUUID()}`, line).finally(() => this.saving.delete(saving))
    this.saving.add(saving)
  }

  private async until({ chat }: Unsent, id: string, text: string): Promise<void> {
    // The chat may have been opened again in another tab: its page hears of it.
    while (!await this.keep(this.drafts()?.shownBy(chat) ?? chat, id, text).catch(() => false))
      await new Promise(resolve => setTimeout(resolve, AGAIN_MS).unref?.())
  }
}
