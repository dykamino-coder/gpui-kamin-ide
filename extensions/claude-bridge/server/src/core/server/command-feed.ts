import type { PtySession } from '../types/pty'
import type { CommandSnapshot } from '@kamin/bridge-contracts/commands'
import type { FeedSocket } from './dashboard-feed'
import { eventBus } from '../events/bus'
import { onCommandsChanged } from '../pty/commands-change'
import { registeredTimers } from '../utils/registered-timers'
import { sendFeed, watchFeedWritable } from './feed-writes'
import { encodeDashboardFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { errorText } from '@kamin/bridge-contracts/error-text'

const { setTimeout, clearTimeout } = registeredTimers('core.server.command-feed')
export interface CommandFeedDeps {
  sessions: () => readonly PtySession[]
  snapshot: (session: PtySession) => Promise<CommandSnapshot>
  allowed: (token?: string) => Promise<boolean>
  writable?: typeof watchFeedWritable
}

/** One shared pass after a command/lifecycle change, with no idle clock. */
export class CommandFeed {
  private readonly subscribers = new Map<FeedSocket, string | undefined>()
  private readonly backpressured = new Map<FeedSocket, () => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private dirty = false
  private unsubscribeListeners: (() => void)[] = []

  constructor(private readonly deps: CommandFeedDeps) {}
  get size(): number {
    return this.subscribers.size
  }

  subscribe(ws: FeedSocket, token: string | undefined): void {
    this.subscribers.set(ws, token)
    if (!this.unsubscribeListeners.length) {
      this.unsubscribeListeners = [
        onCommandsChanged(() => this.changed()),
        ...(['session:created', 'session:destroyed', 'account:updated'] as const).map((type) =>
          eventBus.on(type, () => this.changed()),
        ),
      ]
    }
    this.changed()
  }

  unsubscribe(ws: FeedSocket): void {
    this.backpressured.get(ws)?.()
    this.backpressured.delete(ws)
    this.subscribers.delete(ws)
    if (!this.subscribers.size) this.dispose()
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.dirty = false
    for (const close of this.unsubscribeListeners.splice(0)) close()
    for (const close of this.backpressured.values()) close()
    this.backpressured.clear()
    this.subscribers.clear()
  }

  private changed(): void {
    if (!this.subscribers.size) return
    this.dirty = true
    if (this.timer || this.running) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.tick()
    }, 0)
    this.timer.unref?.()
  }

  /** Overlapping calls share the pass; changes during it get one follow-up. */
  tick(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    if (this.running) return this.running
    this.dirty = false
    this.running = this.pass().finally(() => {
      this.running = undefined
      if (this.dirty) this.changed()
    })
    return this.running
  }

  private async pass(): Promise<void> {
    const entries = [...this.subscribers]
    const verdicts = await Promise.all(entries.map(([, token]) => this.deps.allowed(token).catch(() => false)))
    const targets: FeedSocket[] = []
    entries.forEach(([ws, token], i) => {
      if (ws.readyState !== 1 || !verdicts[i]) {
        if (this.subscribers.get(ws) === token) this.unsubscribe(ws)
      } else if (ws.bufferedAmount <= 1024 * 1024) targets.push(ws)
      else if (!this.backpressured.has(ws)) {
        this.backpressured.set(
          ws,
          (this.deps.writable ?? watchFeedWritable)(ws, () => {
            if (ws.readyState !== 1) return this.unsubscribe(ws)
            if (ws.bufferedAmount > 512 * 1024) return
            this.backpressured.get(ws)?.()
            this.backpressured.delete(ws)
            this.changed()
          }),
        )
      }
    })
    if (!targets.length) return
    const snapshots = await Promise.all(
      this.deps.sessions().map((session) =>
        this.deps.snapshot(session).catch((error: unknown): CommandSnapshot => ({
          sessionId: session.id,
          commands: [],
          error: errorText(error),
        })),
      ),
    )
    const json = encodeDashboardFrame({ type: 'commands:snapshots', data: snapshots, timestamp: Date.now() })
    for (const ws of targets)
      if (ws.readyState === 1 && this.subscribers.has(ws)) {
        try {
          sendFeed(ws, json)
        } catch {
          this.unsubscribe(ws)
        }
      }
  }
}
