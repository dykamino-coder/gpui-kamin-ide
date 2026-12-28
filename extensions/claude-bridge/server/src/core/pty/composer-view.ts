// What is in the CLI's composer: what its screen shows, and what the keys typed
// since then can have left there.
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { observeSubmissionSurface } from './submission-hold-log'
import type { InputSurface } from './terminal-input-screen'
import { TypedKeys } from './typed-keys'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.composer-view')

/** A key reaches the CLI's screen a moment after it was written: a frame
 *  painted in between still shows the composer before that key. The empty
 *  composer must still be the latest frame this long after the key. */
const DRAFT_ECHO_SETTLE_MS = 150

type Question = (then: () => void) => void
const questions = new WeakMap<PtySession, Question>()

/** The CLI can say what is in its composer: `ask` calls back once when it holds no text. */
export function setComposerQuestion(session: PtySession, ask: Question): void {
  questions.set(session, ask)
}

interface ComposerHost {
  /** Bridge is writing: what the composer shows is not the person's. */
  writing(): boolean
  /** The draft the keys had left turned out to be gone. */
  draftGone(): void
}

export class ComposerView {
  surface?: InputSurface
  private readonly keys = new TypedKeys()
  private asking?: ReturnType<typeof setTimeout>

  constructor(
    private readonly session: PtySession,
    private readonly host: ComposerHost,
  ) {}

  /** The person has text in the composer. */
  get draft(): boolean {
    return this.keys.draft
  }

  get lastKeyAt(): number {
    return this.keys.lastAt
  }

  /** A native panel owns both the keys and the messages. */
  get panelOpen(): boolean {
    return this.surface?.kind === 'panel'
  }

  /** The screen says that the CLI takes no message now. */
  get occupied(): boolean {
    return this.panelOpen || this.surface?.kind === 'busy'
  }

  /** Only a freshly returned, empty editor can discard the draft that a native
   *  dialog left behind. */
  show(surface: InputSurface): void {
    const returned = surface.returned > (this.surface?.returned ?? 0)
    this.surface = observeSubmissionSurface(this.session, surface)
    if (returned && surface.draft === '' && !this.host.writing()) this.keys.emptied()
  }

  /** Follows keys the CLI got; true when Enter was among them. */
  typed(data: string): boolean {
    const { keys, session } = this
    const draft = keys.draft
    const entered = keys.type(data, session.arrowsNavigate?.())
    // Keys that answer an open panel edit no draft; the one beneath it stays.
    if (this.panelOpen) keys.draft = draft
    // A console that keeps no typed text (ChatGPT's thread log) has no draft.
    if ((session.pty as { holdsTypedInput?: boolean }).holdsTypedInput === false) keys.draft = false
    this.askWhenEmpty()
    return entered
  }

  /** Bridge empties the composer for its own text. */
  takeOver(): void {
    this.keys.draft = false
  }

  /** Keys can only guess whether there is a draft (a digit may answer a dialog,
   *  a backspace may erase it all); an empty composer painted after their echo
   *  is the fact that settles it. */
  settleDraft(): void {
    const { keys } = this
    const undecided = () => keys.draft && !keys.pasting && !this.host.writing() && this.showsEmpty()
    if (!undecided()) return
    const keysAt = keys.lastAt
    const settle = () => {
      if (keys.lastAt !== keysAt || !undecided()) return
      keys.emptied()
      this.host.draftGone()
    }
    const wait = keysAt + DRAFT_ECHO_SETTLE_MS - Date.now()
    if (wait <= 0) settle()
    else setTimeout(settle, wait).unref?.()
  }

  /** The CLI knows how the text left its composer; the keys and a partly painted screen do not.
   *  It is asked after the echo of the last key: what it said before is of a composer without it. */
  private askWhenEmpty(): void {
    clearTimeout(this.asking)
    const { keys } = this
    const ask = questions.get(this.session)
    if (!ask || !keys.draft) return
    const keysAt = keys.lastAt
    const told = () => {
      if (keys.lastAt !== keysAt || !keys.draft) return
      if (keys.pasting || this.host.writing()) return this.askWhenEmpty()
      keys.emptied()
      this.host.draftGone()
    }
    this.asking = setTimeout(() => ask(told), DRAFT_ECHO_SETTLE_MS)
    this.asking.unref?.()
  }

  private showsEmpty(): boolean {
    const { surface } = this
    return (surface?.kind === 'composer' || surface?.kind === 'busy') && !!surface.complete && surface.draft === ''
  }
}
