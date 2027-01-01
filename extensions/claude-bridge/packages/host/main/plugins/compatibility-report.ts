// The compatibility report kept ready for the page. Reading it takes the plugin
// files here and an answer of the server, too long for a page that is shown again
// to stay blank. So the host reads it when something it is made of changes, and a
// page that already shows the current version is told just that.
import { createHash } from 'node:crypto'
import { BridgeHttp, bridgeHttpBase } from '@kamin/bridge-client/http'
import type { CompatibilityAnswer, CompatibilityAsk, CompatibilityReport, CompatibilityState } from '@kamin/bridge-contracts/plugin-compatibility'
import { explainServerError } from '@kamin/bridge-contracts/server-unreachable'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { tokenHash } from '../../sync-namespace'
import { onPluginState } from './plugin-state'
import { errorText } from '@kamin/bridge-contracts/error-text'

export interface CompatibilitySources {
  config: () => { serverUrl?: string; token?: string } | null | undefined
  /** This host's MCP servers. They change on their own, so they are read at each answer. */
  servers: () => ExternalMcpServerInfo[]
  /** The hooks that wait for approval, once those approved so far have reached the server. */
  waiting: () => Promise<CompatibilityState['waiting']>
  /** A kept report became another one. */
  announce: () => void
  localIcons?: (report: CompatibilityReport) => Promise<void> | void
}

/** What a read gives; the MCP servers join it at the answer. */
type Read = Pick<CompatibilityState, 'report' | 'waiting' | 'error'>

interface Kept {
  server: { url: string; token: string }
  cwd: string | undefined
  read?: Read
  /** `read` may be shown: nothing on this host changed what it is made of since. */
  current: boolean
  reading?: Promise<void>
  /** Something changed while it was being read. */
  again: boolean
  askedAt: number
}

/** Folders kept at once, and how long a report nobody asks for is still kept ready. */
const FOLDERS = 4
const UNASKED_MS = 10 * 60_000

const failed = (error: string): Read => ({ report: null, waiting: [], error })

export class CompatibilityReports {
  private readonly kept = new Map<string, Kept>()
  readonly dispose: () => void

  constructor(private readonly sources: CompatibilitySources) {
    this.dispose = onPluginState(change => this.changed(change === 'changed'))
  }

  async ask(ask: CompatibilityAsk): Promise<CompatibilityAnswer> {
    const config = this.sources.config()
    if (!config?.serverUrl || !config.token)
      return this.answer(failed('Connect to a Bridge server to see what each engine supports.'), ask.version)
    const kept = this.of({ url: config.serverUrl, token: config.token }, ask.cwd)
    kept.askedAt = Date.now()
    // What the host cannot see change, such as an upload from another device, is
    // looked for behind the answer; the page is told when there was something.
    const reading = ask.read === 'settled' ? undefined : this.read(kept)
    if (ask.read === 'again') await reading
    if (ask.read !== 'ready') while (!kept.current) await this.read(kept)
    return kept.current && kept.read ? this.answer(kept.read, ask.version) : { reading: true }
  }

  private answer(read: Read, version: string | undefined): CompatibilityAnswer {
    const state: CompatibilityState = { ...read, mcp: this.sources.servers().filter(server => server.pluginName) }
    const now = createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 16)
    return now === version ? { version: now, unchanged: true } : { version: now, state }
  }

  private of(server: Kept['server'], cwd: string | undefined): Kept {
    const key = JSON.stringify([server.url, tokenHash(server.token), cwd ?? null])
    const kept = this.kept.get(key) ?? { server, cwd, current: false, again: false, askedAt: 0 }
    this.kept.delete(key) // the last asked for goes last
    this.kept.set(key, kept)
    for (const old of this.kept.keys()) { if (this.kept.size <= FOLDERS) break; this.kept.delete(old) }
    return kept
  }

  private changed(outdated: boolean): void {
    for (const [key, kept] of this.kept) {
      if (Date.now() - kept.askedAt > UNASKED_MS) { this.kept.delete(key); continue }
      if (outdated) kept.current = false
      kept.again = true
      void this.read(kept)
    }
  }

  /** Reads until nothing changed meanwhile; one read at a time per folder. */
  private read(kept: Kept): Promise<void> {
    return kept.reading ??= (async () => {
      let next: Read
      do {
        // A review is announced just before its upload starts: let it, so that `waiting` waits for it.
        await Promise.resolve()
        kept.again = false
        next = await this.collect(kept).catch(error => failed(errorText(error)))
      } while (kept.again)
      const changed = kept.read !== undefined && JSON.stringify(kept.read) !== JSON.stringify(next)
      kept.read = next
      kept.current = true
      kept.reading = undefined
      if (changed) this.sources.announce()
    })()
  }

  private async collect({ server, cwd }: Kept): Promise<Read> {
    const waiting = await this.sources.waiting()
    const base = bridgeHttpBase(server.url)
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''
    const answer = await new BridgeHttp(base, server.token).serverFetch(`/api/sync/${tokenHash(server.token)}/compatibility${query}`, {
      headers: { Authorization: `Bearer ${server.token}` },
    })
    if (!answer.ok) return failed(answer.status === 0 ? explainServerError(base, answer.error) : answer.error || `The server answered ${answer.status}.`)
    const report = answer.data as CompatibilityReport | null
    if (Array.isArray(report?.plugins)) await this.sources.localIcons?.(report)
    return report && Array.isArray(report.plugins)
      ? { report, waiting, error: null }
      : failed('The server did not answer with a compatibility report. It may be older than this client.')
  }
}
