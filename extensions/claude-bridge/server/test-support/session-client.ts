import { expect } from 'vitest'
import WebSocket from 'ws'

export type Frame = Record<string, any> & { type: string }

export class Client {
  private static readonly sockets = new Set<WebSocket>()
  private requestedEngine?: string
  private switchTarget?: string
  readonly frames: Frame[] = []
  private waiters: Array<{ pred: (f: Frame) => boolean; resolve: (f: Frame) => void }> = []
  /** Answers every mcp:call like the KaminIDE host would. */
  mcpReply: (frame: Frame) => unknown = (f) => ({ content: [{ type: 'text', text: `host ran ${f.toolName}` }] })
  readonly mcpCalls: Frame[] = []

  protected constructor(
    readonly ws: WebSocket,
    private readonly waitMs = 10_000,
  ) {
    Client.sockets.add(ws)
    ws.once('close', () => Client.sockets.delete(ws))
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as Frame
      // Assert at the wire, including tests which only wait for an answer.
      // A resume follows the saved conversation, not the caller's default.
      if (frame.type === 'session:created' && this.requestedEngine) {
        expect.soft(frame.engine, 'session:create started a different engine').toBe(this.requestedEngine)
        this.requestedEngine = undefined
      }
      if (frame.type === 'session:restarted' && frame.engineSwitch && this.switchTarget) {
        expect.soft(frame.engine, 'session:switch-engine started a different engine').toBe(this.switchTarget)
        this.switchTarget = undefined
      }
      this.frames.push(frame)
      if (frame.type === 'mcp:call') this.mcpCalls.push(frame)
      this.respond(frame)
      for (const w of [...this.waiters]) {
        if (w.pred(frame)) {
          this.waiters.splice(this.waiters.indexOf(w), 1)
          w.resolve(frame)
        }
      }
    })
  }

  protected respond(frame: Frame): void {
    if (frame.type !== 'mcp:call') return
    this.send({
      type: 'mcp:response',
      requestId: frame.requestId,
      ...(frame.taskOwner ? { taskOwner: frame.taskOwner, sessionId: frame.sessionId } : {}),
      result: this.mcpReply(frame),
    })
  }

  protected static async connect(port: number): Promise<WebSocket> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session`)
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
    return ws
  }

  static async open(port: number): Promise<Client> {
    return new Client(await this.connect(port))
  }

  /** An assertion can skip close(), and an ended session no longer owns its
   * socket. Release test-owned transports even when shutdownAll cannot find them. */
  static async closeAll(): Promise<void> {
    await Promise.all(
      [...Client.sockets].map(
        (ws) =>
          new Promise<void>((resolve) => {
            ws.once('close', () => resolve())
            // Flush any queued session:end before the close handshake, just
            // as an ordinary client does. Destroying the transport here can
            // discard the frame and leave a live binding for the next test.
            ws.close()
          }),
      ),
    )
  }

  send(msg: Frame): void {
    if (msg.type === 'session:create') this.requestedEngine = msg.engine
    if (msg.type === 'session:resume') this.requestedEngine = undefined
    if (msg.type === 'session:switch-engine') this.switchTarget = msg.engine
    this.ws.send(JSON.stringify(msg))
  }

  next(pred: (f: Frame) => boolean, timeoutMs = this.waitMs, from = 0): Promise<Frame> {
    for (let i = from; i < this.frames.length; i++) {
      const frame = this.frames[i]!
      if (pred(frame)) return Promise.resolve(frame)
    }
    const timeout = new Error('timeout waiting for frame')
    return new Promise((resolve, reject) => {
      const waiter = { pred, resolve: (f: Frame) => (clearTimeout(timer), resolve(f)) }
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        timeout.message += `; got ${this.types()}`
        reject(timeout)
      }, timeoutMs)
      this.waiters.push(waiter)
    })
  }

  /** PTY output is a byte stream: a marker may span several WebSocket frames. */
  async output(text: string, from = 0): Promise<void> {
    await this.next(
      (frame) =>
        frame.type === 'session:output' &&
        this.frames
          .slice(from)
          .filter((f) => f.type === 'session:output')
          .map((f) => String(f.data))
          .join('')
          .includes(text),
    ).catch((error: Error) => {
      const output = this.frames
        .slice(from)
        .filter((f) => f.type === 'session:output')
        .map((f) => String(f.data))
        .join('')
      error.message += `; expected output ${JSON.stringify(text)}; output tail ${JSON.stringify(output.slice(-8000))}`
      throw error
    })
  }

  types(): string {
    return this.frames.map((f) => f.type).join(',')
  }

  entries(): Array<Record<string, any>> {
    return this.frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries)
  }

  async entry(pred: (e: Record<string, any>) => boolean, timeoutMs = 10_000): Promise<Record<string, any>> {
    let hit: Record<string, any> | undefined
    await this.next((frame) => {
      if (frame.type !== 'jsonl:entries') return false
      hit = frame.entries.find(pred)
      return hit !== undefined
    }, timeoutMs)
    return hit!
  }

  close(): void {
    this.ws.close()
  }

  async end(sessionId: string): Promise<void> {
    const { eventBus } = await import('../src/core/events/bus')
    // Sending a frame is not an acknowledgement: runtime.close() may otherwise
    // beat session:end and restart a binding that is still alive on the server.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        off()
        reject(new Error('timeout waiting for session:destroyed'))
      }, this.waitMs)
      const off = eventBus.on('session:destroyed', (event) => {
        if ((event.data as { sessionId: string }).sessionId !== sessionId) return
        clearTimeout(timer)
        off()
        resolve()
      })
      this.send({ type: 'session:end' })
    })
  }
}

export const text = (e: Record<string, any>): string =>
  typeof e.message?.content === 'string'
    ? e.message.content
    : (e.message?.content ?? []).map((b: any) => b.text ?? b.thinking ?? JSON.stringify(b.content ?? '')).join('')
