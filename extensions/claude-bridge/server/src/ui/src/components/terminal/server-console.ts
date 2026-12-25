// The dashboard's console: what it was asked to run, and the terminal and the
// connection that run it.
import { signal, type ReadonlySignal } from '@preact/signals'
import { ConsoleConnection } from './console-connection'
import { openConsoleView, type ConsoleView } from './console-view'
import type { TerminalEngine } from './quick-commands'

export interface ConsoleLaunch {
  command: string
  /** Empty for the console's plain shell. */
  engine: TerminalEngine | ''
  /** Shown above the terminal, never in the TUI's screen. */
  notice: string | null
}

export interface ConsoleState {
  status: 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'
  /** Why the last CLI ended. */
  error: string
  notice: string | null
  hasOutput: boolean
}

const IDLE: ConsoleState = { status: 'idle', error: '', notice: null, hasOutput: false }

export class ServerConsole {
  private readonly current = signal(IDLE)
  private view: ConsoleView | undefined
  private connection: ConsoleConnection | undefined
  /** What the console runs, ran last, or will run once its terminal is ready. */
  private wanted: ConsoleLaunch | undefined
  /** `wanted` runs or waits for the terminal. */
  private busy = false
  /** One per emptied screen: an older launch does not come back over a newer one. */
  private turn = 0

  get state(): ReadonlySignal<ConsoleState> {
    return this.current
  }

  /** The engine of the CLI that runs or waits; empty for a shell and for nothing. */
  get engine(): TerminalEngine | '' {
    return (this.busy && this.wanted?.engine) || ''
  }

  /** Shows the console in `container` until the returned function is called. */
  attach(container: HTMLElement): () => void {
    const shown = new AbortController()
    void openConsoleView(
      container,
      {
        input: (data, byUser) => this.connection?.send({ type: 'input', data, ...(byUser ? { user: true } : {}) }),
        resized: ({ cols, rows }) => this.connection?.send({ type: 'resize', cols, rows }),
      },
      shown.signal,
    ).then((view) => {
      this.view = view
      if (view && this.busy) this.open()
    })
    return () => {
      shown.abort()
      this.disconnect()
      this.view?.dispose()
      this.view = undefined
    }
  }

  /** Runs a command in place of the one that runs. Asked for what already runs
   *  or waits, it changes nothing. */
  launch(next: ConsoleLaunch): void {
    const { wanted } = this
    if (this.busy && wanted?.engine === next.engine && wanted.command === next.command) return
    this.wanted = next
    this.busy = true
    this.open()
  }

  /** Runs the last command anew. */
  reconnect(): void {
    if (!this.wanted) return
    this.busy = true
    this.open()
  }

  /** Asks the CLI to draw its screen once more. */
  redraw(): void {
    this.connection?.send({ type: 'refresh' })
  }

  /** Ends the CLI and empties the terminal. */
  exit(): void {
    this.wanted = undefined
    this.empty(() => {})
  }

  private open(): void {
    const launch = this.wanted
    if (!launch || !this.view) return
    this.empty((view) => this.connect(view, launch))
    this.busy = true
    this.set({ notice: launch.notice })
  }

  private empty(then: (view: ConsoleView) => void): void {
    this.disconnect()
    this.current.value = IDLE
    const { view } = this
    const turn = ++this.turn
    view?.clear(() => turn === this.turn && then(view))
  }

  private disconnect(): void {
    this.busy = false
    this.connection?.close()
    this.connection = undefined
  }

  private connect(view: ConsoleView, launch: ConsoleLaunch): void {
    this.set({ status: 'connecting' })
    // Each run was asked for by a button, which would keep the keyboard.
    view.focus()
    this.connection = new ConsoleConnection(view, launch, {
      opened: () => this.set({ status: 'connected' }),
      output: () => this.current.value.hasOutput || this.set({ hasOutput: true }),
      notice: (notice) => {
        this.wanted = { ...launch, notice }
        this.set({ notice })
      },
      ended: (status, error) => {
        this.disconnect()
        this.set({ status, error })
      },
    })
  }

  private set(change: Partial<ConsoleState>): void {
    this.current.value = { ...this.current.value, ...change }
  }
}
