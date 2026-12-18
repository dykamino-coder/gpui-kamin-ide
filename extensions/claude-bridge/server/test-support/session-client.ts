import WebSocket from 'ws'

export type Frame = Record<string, any> & { type: string }

export class Client {
  private static readonly sockets = new Set<WebSocket>()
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

  protected static async connect<T extends Client>(port: number, create: (ws: WebSocket) => T): Promise<T> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session`)
    // ws может разобрать первый frame сразу после handshake, до продолжения
    // await open. Подключаем обработчики клиента до начала чтения транспорта.
    const client = create(ws)
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        ws.off('open', opened)
        ws.off('error', failed)
      }
      const opened = () => {
        cleanup()
        resolve()
      }
      const failed = (error: Error) => {
        cleanup()
        reject(error)
      }
      ws.once('open', opened).once('error', failed)
    })
    return client
  }

  static async open(port: number): Promise<Client> {
    return this.connect(port, (ws) => new Client(ws))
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
  async output(text: string, from = 0, timeoutMs = this.waitMs): Promise<void> {
    await this.next(
      (frame) =>
        frame.type === 'session:output' &&
        this.frames
          .slice(from)
          .filter((f) => f.type === 'session:output')
          .map((f) => String(f.data))
          .join('')
          .includes(text),
      timeoutMs,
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
