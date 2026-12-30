// The ChatGPT account of this server: its state, limits and sign-in. State is
// cached here and kept fresh by the app-server's account notifications.
import type { EngineRateLimits } from '../../shared/engine-rate-limits'
import { observationTime } from '../engine/observation'
import { debugLog, infoLog, warnLog } from '../logging'
import { classifyCodexError, type CodexErrorInfo } from './codex-errors'
import type { CodexHost } from './codex-host'
import { parseCodexRateLimits } from './codex-rate-limits'
import type { CodexNetwork } from './network-cause'

export interface CodexAccountStatus {
  observedAt?: string
  loggedIn: boolean
  email: string | null
  planType: string | null
  /** Auth mode other than ChatGPT (API key, …) is reported but not used by Bridge. */
  accountType: string | null
  /** A device-code login started from the dashboard and not finished yet. */
  pendingLogin: CodexDeviceLogin | null
  /** Last failed login or account probe, already in plain language. */
  error: CodexErrorInfo | null
  /** The account read itself failed (proxy, TLS, network): `loggedIn` is then
   *  unknown, not a sign-out, and `error` says why. */
  checkFailed?: boolean
}
export interface CodexDeviceLogin {
  loginId: string
  verificationUrl: string
  userCode: string
  startedAt: number
}

interface AccountHost {
  host(): Promise<CodexHost>
  network: CodexNetwork
  ttlMs?: number
  /** Everything known of the account is out of date. */
  changed(): void
}

const TTL_MS = 60_000
const SIGNED_OUT = { loggedIn: false, email: null, planType: null, accountType: null }

export class CodexAccount {
  private last: { value: CodexAccountStatus; at: number } | undefined
  private lastLimits: EngineRateLimits | undefined
  private readingLimits: Promise<EngineRateLimits> | undefined
  private pending: CodexDeviceLogin | null = null
  private lastError: CodexErrorInfo | null = null
  private readonly listeners = new Set<(status: CodexAccountStatus) => void>()
  private readonly ttlMs: number

  constructor(private readonly server: AccountHost) {
    this.ttlMs = server.ttlMs ?? TTL_MS
  }

  get loginPending(): boolean {
    return this.pending !== null
  }

  onChange(listener: (status: CodexAccountStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Reads the account anew and tells the listeners. */
  async announce(): Promise<void> {
    const status = await this.status({ fresh: true })
    for (const listener of this.listeners) listener(status)
  }

  refresh(): void {
    this.announce().catch((error) => warnLog('Refreshing the ChatGPT account failed', { err: String(error) }))
  }

  notification(method: string, params: unknown): void {
    if (method === 'account/login/completed') {
      const p = (params ?? {}) as { loginId?: string | null; success?: boolean; error?: string | null }
      if (!this.pending || !p.loginId || p.loginId === this.pending.loginId) this.pending = null
      this.lastError = p.success ? null : classifyCodexError(p.error ?? 'login failed')
      infoLog('codex login completed', { success: Boolean(p.success) })
    } else if (method !== 'account/updated') {
      return
    }
    this.forget()
    // A failed login ("device code request failed with status 403") names no
    // cause; the probe tells the proxy from OpenAI before the card refreshes.
    if (!this.lastError) return this.refresh()
    void this.server.network.explain(this.lastError).then((info) => {
      this.lastError = info
      this.refresh()
    })
  }

  forget(): void {
    this.last = undefined
    this.lastLimits = undefined
    this.readingLimits = undefined
    this.server.changed()
  }

  /** Last account state read from the app-server, without starting one; null
   *  until the first read (a Claude-only server never starts codex for it). */
  known(): CodexAccountStatus | null {
    return this.last ? { ...this.last.value, pendingLogin: this.pending, error: this.lastError } : null
  }

  async status(options: { fresh?: boolean } = {}): Promise<CodexAccountStatus> {
    if (!options.fresh && this.last && Date.now() - this.last.at < this.ttlMs) return this.known()!
    try {
      const host = await this.server.host()
      const { account } = (await host.rpc.request('account/read', { refreshToken: false })) as {
        account: { type: string; email?: string | null; planType?: string | null } | null
      }
      const value: CodexAccountStatus = {
        observedAt: observationTime(),
        loggedIn: account?.type === 'chatgpt',
        email: account?.email ?? null,
        planType: account?.planType ?? null,
        accountType: account?.type ?? null,
        pendingLogin: this.pending,
        error: this.lastError,
      }
      this.last = { value, at: Date.now() }
      return value
    } catch (error) {
      return {
        ...SIGNED_OUT,
        observedAt: observationTime(),
        pendingLogin: this.pending,
        error: await this.server.network.explain(classifyCodexError((error as Error).message)),
        checkFailed: true,
      }
    }
  }

  /** Последние окна этого аккаунта без запуска app-server. Смена входа очищает lastLimits. */
  knownLimits(): EngineRateLimits | undefined {
    return this.lastLimits
  }

  /** ChatGPT plan windows of the signed-in account (cached for the account TTL). */
  async limits(options: { fresh?: boolean } = {}): Promise<EngineRateLimits> {
    if (!options.fresh && this.lastLimits && Date.now() - this.lastLimits.readAt < this.ttlMs) return this.lastLimits
    if (this.readingLimits) return this.readingLimits
    // Simultaneously restored tabs share one request. An account change
    // invalidates the in-flight read as well as the previous snapshot.
    const read = this.server
      .host()
      .then((host) => host.rpc.request('account/rateLimits/read'))
      .then((answer) => parseCodexRateLimits(answer))
    this.readingLimits = read
    try {
      const limits = await read
      if (this.readingLimits !== read) throw new Error('Codex account changed during the limits read')
      this.lastLimits = limits
      return limits
    } finally {
      if (this.readingLimits === read) this.readingLimits = undefined
    }
  }

  /** Starts the ChatGPT device-code login; the admin opens the URL and enters the code.
   *  Allowed while a console is open (its own Login button is this action): the
   *  app-server's sign-in reaches auth.json, which is watched then (sign-in-watch.ts). */
  async startLogin(): Promise<CodexDeviceLogin> {
    const host = await this.server.host()
    if (this.pending) await this.cancelAt(host, this.pending)
    const res = (await host.rpc.request('account/login/start', { type: 'chatgptDeviceCode' })) as {
      type: string
      loginId: string
      verificationUrl: string
      userCode: string
    }
    if (res.type !== 'chatgptDeviceCode') throw new Error(`unexpected login response ${res.type}`)
    this.lastError = null
    const { loginId, verificationUrl, userCode } = res
    this.pending = { loginId, verificationUrl, userCode, startedAt: Date.now() }
    debugLog('codex device login started', { loginId })
    return this.pending
  }

  async cancelLogin(): Promise<void> {
    const pending = this.pending
    this.pending = null
    if (pending) await this.cancelAt(await this.server.host(), pending)
  }

  private async cancelAt(host: CodexHost, { loginId }: CodexDeviceLogin): Promise<void> {
    await host.rpc.request('account/login/cancel', { loginId }).catch(() => undefined)
  }

  /** Ask CodexRuntime.logout: it refuses while a console is open. */
  async logout(): Promise<void> {
    const host = await this.server.host()
    await host.rpc.request('account/logout')
    this.pending = null
    this.lastError = null
    this.forget()
    this.last = {
      value: { ...SIGNED_OUT, observedAt: observationTime(), pendingLogin: null, error: null },
      at: Date.now(),
    }
    await this.status({ fresh: true })
  }
}
