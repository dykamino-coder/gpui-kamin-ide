// Whether a turn of the thread runs, and whether it still says anything: a
// running turn that emits nothing while no tool runs has stalled.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { lifecycleLog } from '../logging/lifecycle'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.codex-turn-watch')
const DEFAULT_STALL_MS = 5 * 60_000

export class CodexTurnWatch {
  /** A turn runs. */
  open = false
  private readonly tools = new Set<string>()
  private timer: NodeJS.Timeout | undefined
  private stalled = false
  private readonly stallMs: number

  constructor(
    private readonly sessionId: string,
    private readonly say: (text: string, level: 'warning') => void,
    stallMs?: number,
  ) {
    this.stallMs = stallMs ?? (Number(process.env.BRIDGE_CODEX_STALL_MS) || DEFAULT_STALL_MS)
  }

  observe(event: AgentEvent): void {
    switch (event.kind) {
      case 'turn.started':
        this.open = true
        this.tools.clear()
        break
      case 'turn.completed':
      case 'session.exited':
        this.reset()
        return
      case 'tool.started':
        this.tools.add(event.id)
        break
      case 'tool.completed':
        this.tools.delete(event.id)
        break
    }
    if (this.stalled) {
      this.stalled = false
      this.say('ChatGPT is responding again.', 'warning')
    }
    this.arm()
  }

  /** No turn runs any more, however it ended. */
  reset(): void {
    this.open = false
    this.tools.clear()
    this.dispose()
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.stalled = false
  }

  private arm(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.open || this.tools.size > 0) return
    this.timer = setTimeout(() => this.onStall(), this.stallMs)
    this.timer.unref?.()
  }

  private onStall(): void {
    this.timer = undefined
    if (!this.open || this.stalled) return
    this.stalled = true
    const minutes = Math.max(1, Math.round(this.stallMs / 60_000))
    this.say(
      `No response from ChatGPT for ${minutes} min; the reply is still running. Press Stop to interrupt it and send the message again.`,
      'warning',
    )
    lifecycleLog('codex_turn_stalled', { sessionId: this.sessionId, stallMs: this.stallMs })
  }
}
