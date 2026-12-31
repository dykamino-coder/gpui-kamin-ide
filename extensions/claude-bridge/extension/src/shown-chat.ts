import * as kaminide from 'kaminide'
import { onDisplayedTabChange, showsSwitch } from '@kamin/bridge-host/displayed-tab'
import type { BridgeHost } from './bridge-host'
import { DisplayGap } from './display-gap'

/** The program asks again after this: the question may have met a host that is
 *  not there any more. */
const ANSWER_MS = 5000

/** Whether the page that follows the active chat shows it: published for the
 *  surfaces of the program, and answered when the program asks. It holds what
 *  the person types for a chosen chat until the page has this chat. */
export class ShownChat {
  private asked: { sessionId: string; result: Promise<boolean>; answer: (shown: boolean) => void } | undefined
  private readonly gap = new DisplayGap((kid, showing) => {
    void kaminide.sessions.updateSession(kid, { metadata: { bridgeShowing: showing } })
  })
  private readonly stop = onDisplayedTabChange(() => this.tell())

  constructor(private readonly host: Pick<BridgeHost, 'getTabManager' | 'getConfigStore'>, private readonly sessions: ReadonlyMap<string, string>) {}

  activated(session: kaminide.KaminSession | undefined): void {
    if (session) this.gap.activated(session.id)
    this.tell()
  }

  /** Only the ACTIVE session is marked: a stale flag left on an off-screen
   *  session would be a spinner nothing clears. */
  tell(): void {
    const { sessionId, shown } = this.now()
    if (sessionId) this.gap.changed(sessionId, shown)
    if (shown && this.asked?.sessionId === sessionId) this.asked?.answer(true)
  }

  /** Answers `true` once the page shows the chat of this session and nothing
   *  can take it to another one but a later choice. */
  shows(sessionId: string): Promise<boolean> {
    // The cover and the keyboard can both be waiting for this switch.
    // Neither may cancel the other or extend the host's deadline.
    if (this.asked?.sessionId === sessionId) return this.asked.result
    this.asked?.answer(false)
    const now = this.now()
    if (now.shown && now.sessionId === sessionId) return Promise.resolve(true)
    let finish!: (shown: boolean) => void
    const result = new Promise<boolean>((resolve) => { finish = resolve })
    const answer = (shown: boolean) => {
      clearTimeout(timer)
      if (this.asked?.answer === answer) this.asked = undefined
      finish(shown)
    }
    const timer = setTimeout(answer, ANSWER_MS, false)
    this.asked = { sessionId, result, answer }
    return result
  }

  private now(): { sessionId?: string; shown: boolean } {
    // Without a token no session gets a tab: the page shows the setup form for all of them.
    const active = kaminide.sessions.active?.id
    if (active && !this.host.getConfigStore().get().token) return { sessionId: active, shown: true }
    const last = this.host.getTabManager().activeSwitch()
    const sessionId = last.tabId ? this.sessions.get(last.tabId) : undefined
    return { sessionId, shown: showsSwitch(last) }
  }

  dispose(): void {
    this.stop()
    this.asked?.answer(false)
  }
}
