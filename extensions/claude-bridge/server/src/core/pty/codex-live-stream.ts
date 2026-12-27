// The reply being written, sent to the client before its transcript entry
// exists. The projected entry replaces the stream by message.id.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { sendToClient } from './session-io'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.codex-live-stream')
const STREAM_THROTTLE_MS = 100

export class CodexLiveStream {
  private stream: { id: string; turnId: string; text: string; sentAt: number; timer?: NodeJS.Timeout } | undefined

  constructor(private readonly session: PtySession) {}
  delta({ id, delta, turnId }: Extract<AgentEvent, { kind: 'message.assistant.delta' }>): void {
    if (!this.stream || this.stream.id !== id || this.stream.turnId !== turnId) {
      // A retry can replace the open item. Retire its live row only
      // once replacement text arrives, even on a throttled transport.
      if (!delta) return
      if (this.stream?.turnId === turnId) this.sendStub(false)
      this.flush()
      this.stream = { id, turnId, text: '', sentAt: 0 }
    }
    const s = this.stream
    const firstChunk = s.text === ''
    s.text += delta
    if ((this.session.streamProtocol ?? 0) >= 1 && !firstChunk) {
      sendToClient(this.session.ws, {
        type: 'streaming:delta',
        sessionId: this.session.id,
        msgId: id,
        blockIdx: 0,
        appendText: delta,
        kind: 'text',
      })
      return
    }
    if (firstChunk || Date.now() - s.sentAt >= STREAM_THROTTLE_MS) this.sendStub()
    else s.timer ??= setTimeout(() => this.sendStub(), STREAM_THROTTLE_MS)
  }

  private sendStub(streaming = true): void {
    const s = this.stream
    if (!s) return
    clearTimeout(s.timer)
    s.timer = undefined
    s.sentAt = Date.now()
    sendToClient(this.session.ws, {
      type: 'streaming:entry',
      sessionId: this.session.id,
      entry: {
        type: 'assistant',
        uuid: `stream:${s.id}`,
        timestamp: new Date().toISOString(),
        engine: 'codex',
        message: { id: s.id, role: 'assistant', content: streaming ? [{ type: 'text', text: s.text }] : [] },
        __streaming: streaming,
      },
    })
  }

  // A turn may end without item/completed. Its final error notification
  // can precede turn/completed and already owns the reason in the journal.
  finish(event: AgentEvent): AgentEvent | undefined {
    const pending = this.stream
    if (!pending) return
    const failed = event.kind === 'notice' && event.level === 'error' && event.willRetry === false
    if (
      event.kind !== 'session.exited' &&
      !((event.kind === 'turn.completed' || failed) && event.turnId === pending.turnId)
    )
      return
    this.flush()
    if (!pending.text) return
    const { threadId, at } = event
    return { kind: 'message.assistant', threadId, turnId: pending.turnId, at, id: pending.id, text: pending.text }
  }

  flush(): void {
    if (this.stream?.timer) this.sendStub()
    this.stream = undefined
  }

  end(id: string): void {
    if (this.stream?.id === id) {
      clearTimeout(this.stream.timer)
      this.stream = undefined
    }
  }

  dispose(): void {
    clearTimeout(this.stream?.timer)
  }
}
