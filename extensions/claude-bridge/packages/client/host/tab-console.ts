// One chat's console on its way from the server to the views that draw it.
//
// The server sends the console once per connection and live output after it. A
// view that appears later (KaminIDE creates the Console page after the chats
// attached), reloads or was sent nothing for a while asks for it, and gets the
// server's whole text in place of what it draws. The answer and the live output
// come over one socket in the order the server wrote them, so the answer holds
// everything sent before it and nothing sent after it.
import type { ConsoleFrame } from '../session/console-frames.js'
import { TerminalDrawnRelay } from './terminal-drawn-relay.js'

/** The frame is the whole console: for every view of a new connection, or for those that asked. */
export type ConsoleScreen = 'reconnect' | 'asked'
/** Hands one console frame to a view, or to all of them. */
type Give = (tabId: string, data: string, mark?: number, screen?: boolean) => void

export class TabConsole {
  private readonly drawnRelay: TerminalDrawnRelay<unknown>
  /** The server of this connection answers `session:console-request`. */
  private replays = false
  private readonly viewers = new Set<unknown>()
  private reportsVisibility = false
  private process: string | undefined
  /** Views the next answer goes to. */
  private asking: Give[] = []

  constructor(private readonly port: {
    tabId(): string
    send(frame: ConsoleFrame): void
    toViews: Give
  }) {
    // The server holds this chat's CLI while its console output is not drawn;
    // the views report what they drew, the server hears the slowest view.
    this.drawnRelay = new TerminalDrawnRelay(total => port.send({ type: 'session:drawn', total }))
  }

  /** A new connection: the server counts from zero and sends every view the console itself. */
  opened(): void {
    this.drawnRelay.reset()
    this.replays = false
    this.reportsVisibility = false
    this.process = undefined
    this.asking = []
  }

  started(frame: { type: string; sessionId: string; consoleReplay?: 1; consoleVisibility?: 1 }): void {
    if (frame.type !== 'session:restarted') {
      this.replays = frame.consoleReplay === 1
      this.reportsVisibility = frame.consoleVisibility === 1
    }
    this.process = frame.sessionId
    if (this.viewers.size) this.report(true)
  }

  /** Only the first and last reader change the idle policy. A page can keep
   * parsing a hidden terminal, or see a console before it prints a byte. */
  show(view: unknown, visible: boolean): void {
    const seen = this.viewers.size > 0
    if (visible) this.viewers.add(view)
    else this.viewers.delete(view)
    if (seen !== (this.viewers.size > 0)) this.report(!seen)
  }

  private report(visible: boolean): void {
    if (this.process && this.reportsVisibility)
      this.port.send({ type: 'session:console-visible', sessionId: this.process, visible })
  }

  /** The view behind `to` lacks the console. The first answer serves every view
   *  that waits; one that a sleeping chat never sent holds up no later request. */
  attach(to: Give): void {
    if (!this.replays) return
    this.asking.push(to)
    this.port.send({ type: 'session:console-request' })
  }

  /** `view` has drawn this console up to `mark`; null: it no longer draws it. */
  drawn(view: unknown, mark: unknown): void {
    if (mark === null) this.drawnRelay.forget(view)
    else this.drawnRelay.drawn(view, mark)
  }

  output(data: string, total: unknown, screen?: ConsoleScreen): void {
    const tabId = this.port.tabId()
    if (screen) {
      for (const to of screen === 'asked' ? this.asking.splice(0) : [this.port.toViews]) to(tabId, data, undefined, true)
    } else if (typeof total === 'number' && Number.isSafeInteger(total) && total >= 0) {
      this.port.toViews(tabId, data, this.drawnRelay.sent(total))
    } else this.port.toViews(tabId, data)
  }
}