// The status row under a ChatGPT chat's input, tagged as codex usage (the
// webview never shows it in a Claude chat).
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { EngineContextFact } from '@kamin/bridge-contracts/engine-accounting'
import type { CodexRuntime } from '../codex/codex-runtime'
import { codexContextFact } from '../codex/transcript'
import type { PtySession } from '../types/pty'
import { codexPlanUsage } from './session-codex-usage'
import { sessionUsagePublisher } from './usage-publisher'

export class CodexUsageRow {
  /** codex's last count of the thread's context window (its token report). */
  private context: { fact: EngineContextFact; at: string } | null = null

  constructor(
    private readonly session: PtySession,
    private readonly runtime: CodexRuntime,
    private readonly closed: () => boolean,
  ) {}

  /** A token report of the thread. An empty one says nothing. */
  reported(event: Extract<AgentEvent, { kind: 'usage' }>): void {
    const fact = codexContextFact(event)
    if (!fact) return
    this.context = { fact, at: new Date(event.at).toISOString() }
    this.push()
  }

  newThread(): void {
    this.context = null
  }

  /** Read through the runtime's account cache; an unreadable account sends
   *  nothing and the row says it has no plan data. */
  push(): void {
    void this.runtime.account
      .limits()
      .catch(() => null)
      .then((limits) => {
        // Without plan data a known context count still goes to the row.
        if (this.closed() || (!limits && !this.context)) return
        const model = this.session.model ?? null
        const compactAt = this.runtime.models.known(model)?.autoCompactAt
        const usage = codexPlanUsage(limits, model, this.session.effort ?? null, this.context, compactAt)
        sessionUsagePublisher(this.session).publish(usage, { deduplicate: false })
      })
  }
}
