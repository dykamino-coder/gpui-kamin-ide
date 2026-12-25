// One CLI (or shell) of the server's console on its socket, drawn in the view.
import {
  readTerminalServerFrame,
  sendTerminalFrame,
  terminalResize,
  type TerminalClientFrame,
} from '@kamin/bridge-contracts/dashboard-wire'
import type { ConsoleView } from './console-view'

/** Characters drawn between two reports to the server; well under the level
 *  at which the server lets a paused CLI run again. */
const DRAWN_REPORT_STEP = 32 * 1024
/** Output is gathered this long, so a TUI's redraw reaches xterm in one write. */
const GATHER_MS = 4

interface ConnectionHost {
  opened(): void
  output(): void
  notice(text: string): void
  /** The connection is over; `error` is empty when it was simply cut. */
  ended(status: 'disconnected' | 'error', error: string): void
}

export class ConsoleConnection {
  private readonly ws: WebSocket
  private readonly stopShown: () => void
  private live = true
  private gathered = ''
  private timer: ReturnType<typeof setTimeout> | undefined
  private drawn = 0
  private reported = 0

  constructor(
    private readonly view: ConsoleView,
    { engine, command }: { engine: string; command: string },
    private readonly host: ConnectionHost,
  ) {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const query = `engine=${encodeURIComponent(engine)}&command=${encodeURIComponent(command)}`
    this.ws = new WebSocket(`${scheme}//${location.host}/ws/terminal?${query}`)
    this.ws.onopen = () => {
      if (!this.live) return
      host.opened()
      const { cols, rows } = view.fit()
      this.send(terminalResize(cols, rows))
    }
    this.ws.onmessage = ({ data }) => this.live && this.receive(data)
    this.ws.onclose = () => this.end('disconnected')
    this.ws.onerror = () => this.end('error', 'WebSocket connection failed')
    // A page shown again asks the CLI for one redraw: a hidden page's xterm
    // may have skipped frames. An idle visible console asks for nothing.
    this.stopShown = view.onShown(() => this.send({ type: 'refresh' }))
  }

  send(frame: TerminalClientFrame): void {
    if (this.live && this.ws.readyState === WebSocket.OPEN) sendTerminalFrame(this.ws, frame)
  }

  /** Ends the CLI on the server. What it has sent is still drawn. */
  close(): void {
    if (!this.live) return
    this.draw()
    this.live = false
    this.stopShown()
    this.ws.close()
  }

  private end(status: 'disconnected' | 'error', error = ''): void {
    if (!this.live) return
    this.close()
    this.host.ended(status, error)
  }

  private receive(data: unknown): void {
    const frame = readTerminalServerFrame(data)
    switch (frame?.type) {
      case 'output':
        this.host.output()
        this.gathered += frame.data
        clearTimeout(this.timer)
        this.timer = setTimeout(() => this.draw(), GATHER_MS)
        return
      case 'exit':
        this.draw()
        this.view.write(`\r\n\x1b[33m[Process exited with code ${frame.code}]\x1b[0m\r\n`)
        return this.end('disconnected', `Exited with code ${frame.code}`)
      case 'notice':
        return this.host.notice(frame.data)
      case 'error':
        return this.end('error', frame.data)
      case undefined:
        return this.end('error', 'Invalid terminal response')
    }
  }

  private draw(): void {
    clearTimeout(this.timer)
    const text = this.gathered
    if (!text) return
    this.gathered = ''
    this.view.write(text, () => this.noteDrawn(text.length))
  }

  /** The server pauses the CLI while output it sent is not drawn yet. */
  private noteDrawn(length: number): void {
    this.drawn += length
    if (this.drawn - this.reported < DRAWN_REPORT_STEP) return
    this.reported = this.drawn
    this.send({ type: 'drawn', total: this.drawn })
  }
}
