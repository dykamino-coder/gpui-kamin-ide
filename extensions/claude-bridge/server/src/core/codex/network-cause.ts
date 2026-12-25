// What blocks codex from OpenAI, asked at most once per half a minute.
import type { CodexErrorInfo } from './codex-errors'
import type { CodexNetworkReport } from './network-probe'

/** Repeated health/dashboard asks within this window share one probe. */
const REPORT_TTL_MS = 30_000

export class CodexNetwork {
  private last: { value: Promise<CodexNetworkReport>; at: number } | undefined

  constructor(private readonly probe: () => Promise<CodexNetworkReport>) {}

  /** Probe of every host codex needs, through the codex env; asks close
   *  together share one probe (the /health route is public). */
  report(options: { fresh?: boolean } = {}): Promise<CodexNetworkReport> {
    if (!options.fresh && this.last && Date.now() - this.last.at < REPORT_TTL_MS) return this.last.value
    const entry = { value: this.probe(), at: Date.now() }
    this.last = entry
    entry.value.catch(() => {
      if (this.last === entry) this.last = undefined
    })
    return entry.value
  }

  /** codex names no cause for a blocked connection ("workspace routing
   *  discovery failed", a bare 403 at login); ask the network the way codex would. */
  async explain(info: CodexErrorInfo): Promise<CodexErrorInfo> {
    if (info.kind !== 'other' && info.kind !== 'network') return info
    const cause = (await this.report().catch(() => null))?.problem
    if (!cause) return info
    return { kind: cause.kind, message: cause.message, detail: `${info.detail}; ${cause.detail}` }
  }
}
