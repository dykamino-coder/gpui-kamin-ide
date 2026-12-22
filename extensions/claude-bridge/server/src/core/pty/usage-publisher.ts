import type { PtySession } from '../types/pty'
import type { SessionUsage } from '@kamin/bridge-contracts/session-usage'
import { sendToClient } from './session-io'

interface UsageOptions {
  transform?: (usage: SessionUsage) => SessionUsage
  deduplicate?: boolean
}

export class UsagePublisher {
  private last: SessionUsage | undefined
  private key = ''
  private transform: UsageOptions['transform']

  constructor(private readonly session: PtySession) {}

  publish(snapshot: SessionUsage, options: UsageOptions = {}): void {
    this.last = snapshot
    this.transform = options.transform
    const usage = this.transform?.(snapshot) ?? snapshot
    const { observedAt: _observedAt, limitsObservedAt: _limitsObservedAt, ...comparable } = usage
    const key = JSON.stringify(comparable)
    if (options.deduplicate !== false && key === this.key) return
    this.key = key
    this.send(usage)
  }

  resend(): void {
    if (this.last) this.send(this.transform?.(this.last) ?? this.last)
  }

  private send(usage: SessionUsage): void {
    sendToClient(this.session.ws, { type: 'session:usage', sessionId: this.session.id, usage })
  }
}

const publishers = new WeakMap<PtySession, UsagePublisher>()
export function sessionUsagePublisher(session: PtySession): UsagePublisher {
  let publisher = publishers.get(session)
  if (!publisher) {
    publisher = new UsagePublisher(session)
    publishers.set(session, publisher)
  }
  return publisher
}
