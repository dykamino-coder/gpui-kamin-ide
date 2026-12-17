// Владелец отчётов команд: объединяет события состояния без опроса простоя.
import type { ClientMessage } from '@kamin/bridge-contracts/mcp-protocol'

type Report = Extract<ClientMessage, { type: 'commands:report' }>['report']

/** Coalesce state changes without an idle timer or snapshots on output chunks. */
export class CommandReporter {
  private queued = false
  private session = ''
  private populated = false

  constructor(
    private readonly currentSession: () => string | undefined,
    private readonly snapshot: () => Report,
    private readonly send: (report: Report) => void,
  ) {}

  changed(): void {
    if (this.queued || !this.currentSession()) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      this.report()
    })
  }

  report(force = false): void {
    const session = this.currentSession()
    if (!session) return
    if (session !== this.session) { this.session = session; this.populated = false }
    const report = this.snapshot()
    const populated = !!(report.calls.length || report.shells.length)
    if (!force && !populated && !this.populated) return
    this.populated = populated
    this.send(report)
  }
}
