// The chat's own side question (a driver's `sideCommand`). The CLI answers it in a
// panel over its prompt, which takes every key until it is closed, and stores
// neither the question nor the answer. So the chat gets both as a local answer, and
// the panel is closed once the answer is there: the next message needs the prompt.
import type { PtySession } from '../types/pty'
import type { SynthAssistantEntry } from '../proxy/entry-synthesizer'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { registeredTimers } from '../utils/registered-timers'
import { engineDriver } from './engine-drivers'
import { publishSubmission } from './submission-receipts'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.side-question')
/** Until the CLI asks the model, and until the model says its first word. */
const REQUEST_MS = 10_000
const ANSWER_MS = 90_000
/** Between two copies of an answer that is being written. */
const COPY_MS = 100
/** A panel that is still there so long after its answer is the person's to close. */
const CLOSE_MS = 2_000
/** What the chat says of an answer that did not come to its end: in its place, and
 *  beside the name of one that had begun. Never in its text, which is the model's. */
const IN_CONSOLE = { none: 'The answer is in the console.', cut: 'the rest is in the console' }
const STOPPED = { none: 'Stopped before the answer.', cut: 'stopped before the end' }
/** Bridge's own words for an answer whose stream broke (entry-synthesizer.ts). */
const BROKEN = new Set<unknown>(['upstream-error', 'sse-event-too-large', 'error'])

interface Asked {
  id: string
  userText: string
  createdAt: number
}

interface Panel {
  open(): boolean
  /** The prompt is free: the panel is gone. */
  idle(): boolean
  /** A turn runs: a dialog that is open now may be a question of it. */
  working(): boolean
  close(): boolean
  changed(): void
}

export class SideQuestion {
  /** `closing`: Escape is on its way, the CLI still draws the panel. */
  private stage?: 'asked' | 'answered' | 'closing'
  private overdue = false
  private item?: Asked & { question: string; text: string }
  private timer?: NodeJS.Timeout

  constructor(
    private readonly session: PtySession,
    private readonly panel: Panel,
  ) {}

  /** The panel is Bridge's own business until it is gone: nothing waits for the person. */
  get own(): boolean {
    return this.stage !== undefined
  }

  /** The CLI took this command. True: it is a side question, told from here on. */
  begin(item: Asked): boolean {
    this.forget()
    const [, name, question] = TERMINAL_COMMAND.exec(item.userText) ?? []
    const { engine } = this.session
    if (!question?.trim() || !engine || engineDriver(engine).sideCommand !== name?.toLowerCase()) return false
    this.item = { ...item, question: question.trim(), text: '' }
    this.stage = 'asked'
    this.overdue = false
    this.wait(REQUEST_MS)
    this.tell(this.item, '', false)
    return true
  }

  /** Takes the answer to this question of the CLI, if it is the chat's. */
  answer(question: string | undefined): ((entry: SynthAssistantEntry) => void) | undefined {
    const { item } = this
    if (!item || this.stage !== 'asked' || question?.trim() !== item.question) return undefined
    this.wait(ANSWER_MS)
    let told = 0
    return (entry) => {
      if (this.item !== item) return
      clearTimeout(this.timer)
      item.text = entry.message.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
      if (!entry.__streaming) return this.finish(!!item.text && !BROKEN.has(entry.message.stop_reason))
      if (Date.now() - told < COPY_MS) return
      told = Date.now()
      this.tell(item, item.text, false)
    }
  }

  /** Closes the panel of an answer that is in the chat, as soon as no turn runs. */
  settle(): void {
    if (!this.stage || this.stage === 'asked' || this.panel.working()) return
    if (!this.panel.open()) {
      if (this.stage === 'answered' && !this.panel.idle()) return
      clearTimeout(this.timer)
      this.stage = undefined
    } else if (this.stage === 'answered') {
      if (this.panel.close()) this.closing()
      else if (!this.overdue) this.wait(CLOSE_MS)
      this.overdue = true
    }
  }

  /** The person's Stop closed the panel. */
  stopped(): void {
    if (!this.stage) return
    this.closing()
    this.end(STOPPED)
  }

  private closing(): void {
    this.stage = 'closing'
    this.wait(CLOSE_MS)
  }

  /** The person took the console: what is open there is theirs. */
  forget(): void {
    if (this.stage === 'asked') this.finish(false)
    this.stage = undefined
  }

  private wait(ms: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.finish(false), ms)
    this.timer.unref()
  }

  private finish(answered: boolean): void {
    clearTimeout(this.timer)
    this.stage = answered ? 'answered' : undefined
    this.end(answered ? undefined : IN_CONSOLE)
    this.settle()
    this.panel.changed()
  }

  /** `why`: the answer is not whole. */
  private end(why?: typeof STOPPED): void {
    const { item } = this
    this.item = undefined
    if (item) this.tell(item, item.text || (why?.none ?? ''), true, item.text && why ? why.cut : undefined)
  }

  private tell({ id, userText, createdAt }: Asked, localResponse: string, done: boolean, cut?: string): void {
    publishSubmission(this.session, {
      type: 'session:submission',
      sessionId: this.session.id,
      id,
      text: userText,
      createdAt,
      state: done ? 'read' : 'sending',
      cancelable: false,
      ...(done ? { committed: true } : {}),
      localResponse,
      localResponseTitle: cut ? `Side question · ${cut}` : 'Side question',
    })
  }
}
