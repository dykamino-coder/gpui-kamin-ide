// A Bridge server for tests of a restart: it keeps no session over it.
import { WebSocketServer, type WebSocket } from 'ws'
import type { AddressInfo } from 'node:net'

/** A server that runs a session per conversation until it stops. `lazy`: it knows attachOnly. */
export class Server {
  private static next = 0
  private static created = 0
  readonly generation = ++Server.next
  started: string[] = []
  asleep: string[] = []
  sent: Array<[string, string]> = []
  private readonly running = new Map<string, WebSocket>()
  private readonly opened = new Map<string, WebSocket>()
  private constructor(private readonly wss: WebSocketServer, lazy: boolean) {
    wss.on('connection', socket => socket.on('message', raw => {
      const frame = JSON.parse(String(raw))
      if (frame.type === 'session:ping') return void socket.send(JSON.stringify({ type: 'session:pong' }))
      if (frame.type === 'session:submitText') return void this.sent.push([[...this.running, ...this.opened].find(([, held]) => held === socket)![0], frame.data])
      if (frame.type === 'session:end') return void socket.send(JSON.stringify({ type: 'session:handoff', sessionId: `${[...this.opened].find(([, held]) => held === socket)?.[0]}-asleep`, transferable: [] }))
      if (frame.type !== 'session:resume' && frame.type !== 'session:create') return
      const id = frame.type === 'session:create' ? `new-${++Server.created}` : frame.conversationId as string
      if (lazy && frame.startAsleep && !this.running.has(id)) {
        this.asleep.push(id)
        this.opened.set(id, socket)
        const sessionId = `${id}-asleep`
        socket.send(JSON.stringify({ type: 'session:created', sessionId, cliPending: true }))
        return void socket.send(JSON.stringify({ type: 'session:activity', sessionId, hookDriven: true, rawTitle: '', isWorking: false, promptReady: true, hibernation: 'asleep' }))
      }
      if (lazy && frame.attachOnly && !this.running.has(id)) return void socket.send(JSON.stringify({ type: 'session:not-running' }))
      this.started.push(id)
      this.running.set(id, socket)
      this.tell(id, { type: 'session:created', sessionId: this.session(id), engine: frame.engine })
    }))
  }
  static async start(port = 0, lazy = true): Promise<Server> {
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    await new Promise(resolve => wss.once('listening', resolve))
    return new Server(wss, lazy)
  }
  get port(): number { return (this.wss.address() as AddressInfo).port }
  session(id: string): string { return `${id}@${this.generation}` }
  tell(id: string, frame: object): void { this.running.get(id)!.send(JSON.stringify(frame)) }
  async stop(): Promise<void> {
    for (const socket of this.wss.clients) socket.terminate()
    await new Promise(resolve => this.wss.close(resolve))
  }
}
