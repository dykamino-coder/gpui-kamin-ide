import { randomUUID } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { getSessionInputSnapshot } from './session-input-coordinator'
import { sendToClient, writeInputToSession } from './session-io'
import { SideQuestion } from './side-question'

/** A dialog of the CLI that holds the chat, and the buttons that close it.
 *  State transitions and user input invalidate the buttons; a redraw is not a
 *  new dialog. The CLI does not expose an invisible dialog identity. */
export class CliDialog {
  private readonly id = randomUUID()
  private revision = 0
  readonly side: SideQuestion

  constructor(
    private readonly session: PtySession,
    private readonly shown: () => { blocked: boolean; panel: boolean; working: boolean; idle: boolean },
    private readonly refresh: () => void,
    /** What the chat is told about its CLI may differ now. */
    changed: () => void,
  ) {
    this.side = new SideQuestion(session, {
      open: () => this.epoch() !== undefined,
      idle: () => shown().idle,
      working: () => shown().working,
      close: () => this.close(),
      changed,
    })
  }

  changed(): void {
    this.revision++
  }

  /** The person typed in the console. */
  typed(): void {
    this.changed()
    this.side.forget()
  }

  /** A dialog the CLI reported (OSC blocked) or a panel its screen shows while
   *  nothing of Bridge's is typing: a menu its own paste opened (completion of
   *  a command) or its own preparation's panel is not the user's to close. */
  epoch(): string | undefined {
    const { blocked, panel } = this.shown()
    const open = blocked || (panel && !getSessionInputSnapshot(this.session).activeKind)
    return open ? `${this.id}:${this.revision}` : undefined
  }

  private inputFree(): boolean {
    const input = getSessionInputSnapshot(this.session)
    return !input.activeKind && !input.queuedSubmissions
  }

  /** Stop or Escape from the chat while no turn runs: what holds the chat is a
   *  dialog the CLI opened between turns (a command's own screen, such as
   *  /mcp), and Escape closes it as it does from the console. Ctrl+C there
   *  left the dialog open and the chat busy. */
  close(): boolean {
    if (this.epoch() === undefined || !this.inputFree()) return false
    if (!writeInputToSession(this.session, '\x1b')) return false
    this.refresh()
    return true
  }

  /** The close button of a waiting message. */
  closeFor(id: string, waiting: boolean, epoch: string | undefined, origin: PtySession['ws']): void {
    // No await between compare and write. The first click consumes the epoch,
    // including a second client clicking the same rendered button.
    if (typeof epoch === 'string' && epoch === this.epoch() && waiting && this.inputFree()) {
      writeInputToSession(this.session, '\x1b')
      this.refresh()
      return
    }
    sendToClient(origin, {
      type: 'session:submission',
      sessionId: this.session.id,
      id,
      actionRejected: true,
      dialogEpoch: this.epoch(),
      warning: 'The dialog changed. Check the terminal and use the updated action.',
    })
  }
}
