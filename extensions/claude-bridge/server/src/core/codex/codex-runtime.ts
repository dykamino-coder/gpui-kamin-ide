// ============================================================================
// The Bridge server's single codex runtime.
//
// Owner decision: one shared ChatGPT account per Bridge server, so one
// CODEX_HOME and one `codex app-server` (CodexHostRegistry) for all codex
// chats — a single writer of auth.json cannot race a token refresh. Chats are
// threads on that process. Login is the device-code flow, started by an
// administrator from the dashboard; account state is cached here and kept
// fresh by the app-server's account notifications.
// ============================================================================

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { injectProxyEnv } from '../config/settings'
import { debugLog, infoLog, warnLog } from '../logging'
import { resolveCodexCommand, type CodexCommand } from './binary'
import { CodexHost, CodexHostRegistry, type RestartPolicy } from './codex-host'
import { acquireCodexHomeLock, type CodexHomeLock } from './codex-home-lock'
import {
  assertBridgeOwnedHome,
  buildCodexEnv,
  defaultCodexHome,
  migrateLegacyCodexHome,
  prepareCodexHome,
} from './codex-home'
import { classifyCodexError, type CodexErrorInfo } from './codex-errors'
import { codexLockdownConfig, toConfigOverrides } from './config-toml'
import { buildPatchedCatalog, type ModelCatalog } from './model-catalog'
import { probeCodexNetwork, type CodexNetworkReport } from './network-probe'
import { currentModels } from './model-list-filter'
import { parseCodexRateLimits } from './codex-rate-limits'
import { observationTime } from '../engine/observation'
import { catalogCapacity } from '../engine/native-capacity'
import type { EngineRateLimits } from '../../shared/engine-rate-limits'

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

/** Whether this server can run codex at all (the image ships a pinned binary). */
export interface CodexAvailability {
  observedAt?: string
  available: boolean
  /** `codex --version` of the binary Bridge launches, e.g. `0.160.1`. */
  version: string | null
  /** Plain-language reason when unavailable. */
  reason: string | null
}

const AVAILABILITY_RETRY_MS = 30_000

/** `codex-cli 0.160.1` → `0.160.1` (the raw first line if it has no version). */
export function parseCodexVersion(output: string): string | null {
  const line = output
    .split(/\r?\n/)
    .find((l) => l.trim() && !l.startsWith('WARNING'))
    ?.trim()
  if (!line) return null
  return /(\d+\.\d+\.\d+(?:[-+.][\w.]+)?)/.exec(line)?.[1] ?? line
}

/** Why codex could not be launched, for the selector, chat and dashboard. */
export function codexUnavailableReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT' || /\bENOENT\b/.test(text)) return 'codex is not installed on this Bridge server'
  if (code === 'EACCES' || /\bEACCES\b/.test(text)) return 'codex on this Bridge server is not executable'
  const first = text.split(/\r?\n/).find((l) => l.trim()) ?? 'unknown error'
  return `codex does not start on this Bridge server: ${first.slice(0, 200)}`
}

export interface CodexModelOption {
  id: string
  model: string
  displayName: string
  description: string
  isDefault: boolean
  defaultReasoningEffort: string | null
  reasoningEfforts: string[]
  capacity?: import('../engine/native-capacity').NativeCapacity
}

export interface CodexRuntimeOptions {
  env?: NodeJS.ProcessEnv
  home?: string
  command?: CodexCommand
  /** Added to the allowlisted app-server environment (tests: fake-codex knobs). */
  extraEnv?: Record<string, string>
  /** Replaces the real app-server start (tests). */
  startHost?: (home: string) => Promise<CodexHost>
  idleCloseMs?: number
  /** Crash-restart limits of the shared app-server (tests shorten them). */
  restartPolicy?: RestartPolicy
  /** Replaces the `codex --version` probe (tests). */
  probeVersion?: () => Promise<string>
  accountTtlMs?: number
  /** Replaces the network probe behind a failed account read or login (tests). */
  probeNetwork?: (env: NodeJS.ProcessEnv) => Promise<CodexNetworkReport>
  /** How often auth.json is checked while a Codex terminal is open. */
  authWatchMs?: number
  /** A replaced app-server without threads closes after this (tests shorten it). */
  retireGraceMs?: number
}

/** Which sign-in auth.json holds — the auth mode, the ChatGPT account id and a
 *  short digest of an API key, never a token or the key — to tell whether a
 *  terminal session changed the account. codex does not reread an API key
 *  from disk (login/src/auth/manager.rs), so a new key needs a new app-server. */
export function codexAuthIdentity(home: string): string {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')) as {
      auth_mode?: unknown
      OPENAI_API_KEY?: unknown
      tokens?: { account_id?: unknown } | null
    }
    const key =
      typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY
        ? createHash('sha256').update(auth.OPENAI_API_KEY).digest('hex').slice(0, 16)
        : null
    return JSON.stringify([auth.auth_mode ?? null, key, auth.tokens?.account_id ?? null])
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'signed-out' : 'unreadable'
  }
}

const ACCOUNT_TTL_MS = 60_000
/** Repeated health/dashboard asks within this window share one probe. */
const NETWORK_REPORT_TTL_MS = 30_000

function run(command: CodexCommand, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command.command,
      [...command.args, ...args],
      { env, windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}${stderr ? `\n${String(stderr).slice(-2000)}` : ''}`))
        else resolve(String(stdout))
      },
    )
  })
}

export class CodexRuntime {
  readonly home: string
  private readonly env: NodeJS.ProcessEnv
  private readonly registry: CodexHostRegistry
  private catalog: Promise<ModelCatalog> | undefined
  private account: { value: CodexAccountStatus; at: number } | undefined
  private limits: EngineRateLimits | undefined
  private readingLimits: Promise<EngineRateLimits> | undefined
  private pending: CodexDeviceLogin | null = null
  private lastError: CodexErrorInfo | null = null
  private readonly listening = new WeakSet<CodexHost>()
  private readonly accountListeners = new Set<(status: CodexAccountStatus) => void>()
  private probe: { value: Promise<CodexAvailability>; at: number; ok: boolean } | undefined
  private network: { value: Promise<CodexNetworkReport>; at: number } | undefined
  /** Interactive Codex CLIs open on this home. */
  private consoles = 0
  /** The sign-in the app-server for new threads was started on (while a console is open). */
  private identity: string | undefined
  /** One lock per Bridge process on the home, shared by its app-servers
   *  (a replaced one serves its threads next to its successor). */
  private homeLock: { lock: CodexHomeLock; holders: number } | undefined

  constructor(private readonly options: CodexRuntimeOptions = {}) {
    this.env = options.env ?? process.env
    this.home = options.home ?? defaultCodexHome(this.env)
    this.registry = new CodexHostRegistry(
      (home) => (options.startHost ?? ((h) => this.startHost(h)))(home),
      options.restartPolicy,
    )
  }

  /** The shared app-server, started on first use and after it exits. */
  async host(): Promise<CodexHost> {
    const host = await this.registry.acquire(this.home)
    if (!this.listening.has(host)) {
      this.listening.add(host)
      host.onHostNotification((method, params) => this.onAccountNotification(method, params))
    }
    return host
  }

  private async startHost(home: string): Promise<CodexHost> {
    assertBridgeOwnedHome(home, os.homedir(), this.env)
    if (!this.options.home) migrateLegacyCodexHome(home)
    const command = this.options.command ?? resolveCodexCommand({ env: this.env })
    // Same proxy / corporate CA point as the Claude CLI (injectProxyEnv).
    const env = buildCodexEnv({ home, base: this.env, injectProxy: injectProxyEnv, extra: this.options.extraEnv })
    this.catalog ??= buildPatchedCatalog((args) => run(command, args, env)).catch((error) => {
      this.catalog = undefined
      throw error
    })
    const prepared = prepareCodexHome(home, await this.catalog)
    // Never two Bridge processes on one thread store; within this process a
    // replaced app-server shares the lock with its successor.
    const lock = this.holdHomeLock(home)
    infoLog('codex app-server starting', { home })
    try {
      const host = await CodexHost.start(
        {
          command,
          env,
          cwd: home,
          configOverrides: toConfigOverrides(codexLockdownConfig({ catalogPath: prepared.catalogPath })),
          onProtocolError: (error) => warnLog('codex protocol error', { error: error.message }),
        },
        { idleCloseMs: this.options.idleCloseMs },
      )
      host.onClose(() => {
        if (host.crashed) warnLog('codex app-server exited unexpectedly', { home, exit: host.process.exited })
        lock.release()
      })
      return host
    } catch (error) {
      lock.release()
      throw error
    }
  }

  private holdHomeLock(home: string): CodexHomeLock {
    this.homeLock ??= { lock: acquireCodexHomeLock(home), holders: 0 }
    const held = this.homeLock
    held.holders++
    let released = false
    return {
      release: () => {
        if (released) return
        released = true
        if (--held.holders > 0) return
        held.lock.release()
        if (this.homeLock === held) this.homeLock = undefined
      },
    }
  }

  // ── Availability ───────────────────────────────────────────────────────

  /** Runs `codex --version` once; a failure is re-probed after 30 s so a
   *  fixed installation is picked up without a server restart. */
  availability(options: { fresh?: boolean } = {}): Promise<CodexAvailability> {
    const cached = this.probe
    // A known-good answer is kept; a failure (or one in flight) expires.
    if (!options.fresh && cached && (cached.ok || Date.now() - cached.at < AVAILABILITY_RETRY_MS)) return cached.value
    const entry: { value: Promise<CodexAvailability>; at: number; ok: boolean } = {
      value: this.runProbe(),
      at: Date.now(),
      ok: false,
    }
    void entry.value.then((a) => {
      entry.ok = a.available
    })
    this.probe = entry
    return entry.value
  }

  private async runProbe(): Promise<CodexAvailability> {
    const probe = this.options.probeVersion
    // A test runtime with an injected app-server and no binary is available.
    if (!probe && this.options.startHost && !this.options.command)
      return { available: true, version: null, reason: null, observedAt: observationTime() }
    try {
      const output = probe
        ? await probe()
        : await run(this.options.command ?? resolveCodexCommand({ env: this.env }), ['--version'], this.env)
      return { available: true, version: parseCodexVersion(output), reason: null, observedAt: observationTime() }
    } catch (error) {
      const reason = codexUnavailableReason(error)
      warnLog('codex unavailable', { reason })
      return { available: false, version: null, reason, observedAt: observationTime() }
    }
  }

  // ── Account ────────────────────────────────────────────────────────────

  onAccountChange(listener: (status: CodexAccountStatus) => void): () => void {
    this.accountListeners.add(listener)
    return () => this.accountListeners.delete(listener)
  }

  private onAccountNotification(method: string, params: unknown): void {
    if (method === 'account/login/completed') {
      const p = (params ?? {}) as { loginId?: string | null; success?: boolean; error?: string | null }
      if (!this.pending || !p.loginId || p.loginId === this.pending.loginId) this.pending = null
      this.lastError = p.success ? null : classifyCodexError(p.error ?? 'login failed')
      infoLog('codex login completed', { success: Boolean(p.success) })
    } else if (method !== 'account/updated') {
      return
    }
    this.limits = undefined
    this.readingLimits = undefined
    this.account = undefined
    // A failed login ("device code request failed with status 403") names no
    // cause; the probe tells the proxy from OpenAI before the card refreshes.
    const failed = this.lastError
    void (failed ? this.explainFailure(failed).then((info) => void (this.lastError = info)) : Promise.resolve())
      .then(() => this.accountStatus({ fresh: true }))
      .then((status) => {
        for (const listener of this.accountListeners) listener(status)
      })
      .catch(() => undefined)
  }

  /** Last account state read from the app-server, without starting one; null
   *  until the first read (a Claude-only server never starts codex for it). */
  knownAccount(): CodexAccountStatus | null {
    return this.account ? { ...this.account.value, pendingLogin: this.pending, error: this.lastError } : null
  }

  async accountStatus(options: { fresh?: boolean } = {}): Promise<CodexAccountStatus> {
    const ttl = this.options.accountTtlMs ?? ACCOUNT_TTL_MS
    if (!options.fresh && this.account && Date.now() - this.account.at < ttl) {
      return { ...this.account.value, pendingLogin: this.pending, error: this.lastError }
    }
    try {
      const host = await this.host()
      const res = (await host.rpc.request('account/read', { refreshToken: false })) as {
        account: { type: string; email?: string | null; planType?: string | null } | null
      }
      const a = res.account
      const value: CodexAccountStatus = {
        observedAt: observationTime(),
        loggedIn: a?.type === 'chatgpt',
        email: a?.email ?? null,
        planType: a?.planType ?? null,
        accountType: a?.type ?? null,
        pendingLogin: this.pending,
        error: this.lastError,
      }
      this.account = { value, at: Date.now() }
      return value
    } catch (error) {
      return {
        observedAt: observationTime(),
        loggedIn: false,
        email: null,
        planType: null,
        accountType: null,
        pendingLogin: this.pending,
        error: await this.explainFailure(classifyCodexError((error as Error).message)),
        checkFailed: true,
      }
    }
  }

  /** ChatGPT plan windows of the signed-in account (cached for the account TTL). */
  async rateLimits(options: { fresh?: boolean } = {}): Promise<EngineRateLimits> {
    const ttl = this.options.accountTtlMs ?? ACCOUNT_TTL_MS
    if (!options.fresh && this.limits && Date.now() - this.limits.readAt < ttl) return this.limits
    if (this.readingLimits) return this.readingLimits
    // Simultaneously restored tabs share one request. An account change
    // invalidates the in-flight read as well as the previous snapshot.
    const read = this.host()
      .then((host) => host.rpc.request('account/rateLimits/read'))
      .then((parse) => parseCodexRateLimits(parse))
    this.readingLimits = read
    try {
      const limits = await read
      if (this.readingLimits !== read) throw new Error('Codex account changed during the limits read')
      this.limits = limits
      return limits
    } finally {
      if (this.readingLimits === read) this.readingLimits = undefined
    }
  }

  /** Probe of every host codex needs, through the codex env; asks within
   *  NETWORK_REPORT_TTL_MS share one probe (the /health route is public). */
  networkReport(options: { fresh?: boolean } = {}): Promise<CodexNetworkReport> {
    if (!options.fresh && this.network && Date.now() - this.network.at < NETWORK_REPORT_TTL_MS) {
      return this.network.value
    }
    const env = buildCodexEnv({ home: this.home, base: this.env, injectProxy: injectProxyEnv })
    const value = (this.options.probeNetwork ?? probeCodexNetwork)(env)
    const entry = { value, at: Date.now() }
    this.network = entry
    value.catch(() => {
      if (this.network === entry) this.network = undefined
    })
    return value
  }

  /** codex names no cause for a blocked connection ("workspace routing
   *  discovery failed", a bare 403 at login); ask the network the way codex would. */
  async explainFailure(info: CodexErrorInfo): Promise<CodexErrorInfo> {
    if (info.kind !== 'other' && info.kind !== 'network') return info
    const cause = (await this.networkReport().catch(() => null))?.problem
    if (!cause) return info
    return { kind: cause.kind, message: cause.message, detail: `${info.detail}; ${cause.detail}` }
  }

  /** Starts the ChatGPT device-code login; the admin opens the URL and enters the code. */
  async startDeviceLogin(): Promise<CodexDeviceLogin> {
    // Allowed while a console is open (its own Login button is this action):
    // the app-server's sign-in reaches auth.json, which the console lease
    // watches, so new chats and the card follow it (signInChanged).
    const host = await this.host()
    if (this.pending) {
      await host.rpc.request('account/login/cancel', { loginId: this.pending.loginId }).catch(() => undefined)
    }
    const res = (await host.rpc.request('account/login/start', { type: 'chatgptDeviceCode' })) as {
      type: string
      loginId: string
      verificationUrl: string
      userCode: string
    }
    if (res.type !== 'chatgptDeviceCode') throw new Error(`unexpected login response ${res.type}`)
    this.lastError = null
    this.pending = {
      loginId: res.loginId,
      verificationUrl: res.verificationUrl,
      userCode: res.userCode,
      startedAt: Date.now(),
    }
    debugLog('codex device login started', { loginId: res.loginId })
    return this.pending
  }

  async cancelLogin(): Promise<void> {
    const pending = this.pending
    this.pending = null
    if (!pending) return
    const host = await this.host()
    await host.rpc.request('account/login/cancel', { loginId: pending.loginId }).catch(() => undefined)
  }

  async logout(): Promise<void> {
    // A running console keeps the tokens it loaded and would write them back
    // at its next refresh: sign out only with no console open.
    this.refuseWhileConsoleOpen('sign out')
    const host = await this.host()
    await host.rpc.request('account/logout')
    this.account = {
      value: {
        observedAt: observationTime(),
        loggedIn: false,
        email: null,
        planType: null,
        accountType: null,
        pendingLogin: null,
        error: null,
      },
      at: Date.now(),
    }
    this.pending = null
    this.lastError = null
    this.limits = undefined
    this.readingLimits = undefined
    await this.accountStatus({ fresh: true })
  }

  /** The interactive CLI runs next to the shared app-server and its chats.
   *  codex 0.170.0 itself keeps the two apart where they would collide: one
   *  writer per thread (rollout/src/writer_lock.rs, "already has an active
   *  writer") and an auth reload only for the same account id
   *  (login/src/auth/manager.rs). A sign-in changed in the console is seen
   *  while it is open (auth.json is watched): new chats and the account card
   *  move to a new app-server at once, chats already running stay on the old
   *  one until their turn ends and move at their next message
   *  (CodexHostRegistry.replace, CodexSessionBinding.leaveReplacedHost). */
  async acquireTerminal(): Promise<() => Promise<void>> {
    if (this.pending) throw new Error('Finish or cancel Codex login before opening the terminal')
    // Use the normal home migration/preparation path even before the dashboard
    // has opened the account card.
    await this.host()
    assertBridgeOwnedHome(this.home, os.homedir(), this.env)
    if (this.consoles++ === 0) {
      // Still watching for the read a closed console was left without.
      if (this.unwatchWhenRead) this.unwatchWhenRead = false
      else {
        this.identity = codexAuthIdentity(this.home)
        fs.watchFile(this.authFile(), { interval: this.options.authWatchMs ?? 1_000 }, this.onAuthFile)
      }
    }
    let released = false
    return async () => {
      if (released) return
      released = true
      this.signInChanged()
      if (--this.consoles === 0) this.stopWatchingAuth()
      this.account = undefined
      this.limits = undefined
      this.readingLimits = undefined
      const status = await this.accountStatus({ fresh: true })
      for (const listener of this.accountListeners) listener(status)
    }
  }

  private authFile(): string {
    return path.join(this.home, 'auth.json')
  }

  /** The last console closed: stop watching auth.json once it reads whole. A
   *  read mid-write would otherwise end the watch on a sign-in not yet seen. */
  private unwatchWhenRead = false
  private stopWatchingAuth(): void {
    if (codexAuthIdentity(this.home) === 'unreadable') {
      this.unwatchWhenRead = true
      return
    }
    this.unwatchWhenRead = false
    fs.unwatchFile(this.authFile(), this.onAuthFile)
    this.identity = undefined
  }

  private readonly onAuthFile = (): void => {
    const changed = this.signInChanged()
    if (this.unwatchWhenRead && this.consoles === 0) this.stopWatchingAuth()
    if (!changed) return
    void this.accountStatus({ fresh: true })
      .then((status) => {
        for (const listener of this.accountListeners) listener(status)
      })
      .catch(() => undefined)
  }

  /** auth.json names another sign-in than the app-server for new threads was
   *  started on: replace that app-server. */
  private signInChanged(): boolean {
    if (this.identity === undefined) return false
    const now = codexAuthIdentity(this.home)
    // Read while codex rewrites the file: the next check reads it whole.
    if (now === this.identity || now === 'unreadable') return false
    // Opened while the file was being rewritten: the first whole read is the
    // sign-in the console started with, not a change.
    if (this.identity === 'unreadable') {
      this.identity = now
      return false
    }
    this.identity = now
    infoLog('codex sign-in changed in the terminal; new chats get a new app-server', { home: this.home })
    this.registry.replace(
      this.home,
      this.options.retireGraceMs,
      now === 'signed-out' ? 'signed-out' : 'account-changed',
    )
    this.account = undefined
    this.limits = undefined
    this.readingLimits = undefined
    return true
  }

  private refuseWhileConsoleOpen(action: string): void {
    if (this.consoles > 0) throw new Error(`Exit the Codex terminal before you ${action}`)
  }

  // ── Models ─────────────────────────────────────────────────────────────

  async models(): Promise<CodexModelOption[]> {
    return (await this.readModels()).list
  }

  private async readModels(): Promise<NonNullable<CodexRuntime['modelList']>> {
    const host = await this.host()
    const catalog = await this.catalog
    const out: Array<
      CodexModelOption & { hidden: boolean; upgrade: string | null; upgradeInfo: { model?: string | null } | null }
    > = []
    let cursor: string | null = null
    for (let page = 0; page < 20; page++) {
      const res = (await host.rpc.request('model/list', { cursor, includeHidden: false })) as {
        data: Array<{
          id: string
          model: string
          displayName: string
          description: string
          hidden: boolean
          upgrade?: string | null
          upgradeInfo?: { model?: string | null } | null
          isDefault: boolean
          defaultReasoningEffort?: string | null
          supportedReasoningEfforts?: Array<{ reasoningEffort?: string } | string>
        }>
        nextCursor: string | null
      }
      for (const m of res.data) {
        out.push({
          hidden: m.hidden,
          upgrade: m.upgrade ?? null,
          upgradeInfo: m.upgradeInfo ?? null,
          id: m.id,
          model: m.model,
          displayName: m.displayName,
          description: m.description,
          isDefault: m.isDefault,
          defaultReasoningEffort: m.defaultReasoningEffort ?? null,
          reasoningEfforts: (m.supportedReasoningEfforts ?? [])
            .map((e) => (typeof e === 'string' ? e : e.reasoningEffort))
            .filter((e): e is string => typeof e === 'string'),
          capacity: catalogCapacity(catalog?.models.find((entry) => entry.slug === m.model || entry.slug === m.id)),
        })
      }
      cursor = res.nextCursor
      if (!cursor) break
    }
    // Current generation only (model-list-filter); the selector and model
    // changes all read this list.
    const list = currentModels(out).map(
      ({ hidden: _hidden, upgrade: _upgrade, upgradeInfo: _info, ...option }) => option,
    )
    const observation = { at: Date.now(), observedAt: observationTime(), list }
    this.modelList = observation
    return observation
  }

  private modelList: { at: number; observedAt: string; list: CodexModelOption[] } | undefined

  async recentModelObservation(maxAgeMs = 10 * 60_000): Promise<NonNullable<CodexRuntime['modelList']>> {
    if (this.modelList && Date.now() - this.modelList.at < maxAgeMs) return this.modelList
    return this.readModels()
  }

  /** The catalog for a chat's model line: the last list when it is recent
   *  (the selector usually just read it), else one `model/list`. */
  async recentModels(maxAgeMs = 10 * 60_000): Promise<readonly CodexModelOption[]> {
    return (await this.recentModelObservation(maxAgeMs)).list
  }

  /** The catalog entry of `model` from the last list read, if any. */
  knownModel(model: string | null | undefined): CodexModelOption | undefined {
    if (!model) return undefined
    return this.modelList?.list.find((m) => m.model === model || m.id === model)
  }

  async close(): Promise<void> {
    fs.unwatchFile(this.authFile(), this.onAuthFile)
    await this.registry.closeAll()
  }
}

let shared: CodexRuntime | undefined

export function codexRuntime(): CodexRuntime {
  return (shared ??= new CodexRuntime())
}

/** Tests install their own runtime (fake codex, temp home). */
/** @lintignore Used only through a dynamic import, which knip does not follow. */
export function setCodexRuntimeForTests(runtime: CodexRuntime | undefined): void {
  shared = runtime
}

/** Server shutdown: closes the shared app-server if it was ever started. */
export async function shutdownCodexRuntime(): Promise<void> {
  const runtime = shared
  if (runtime) await runtime.close().catch(() => undefined)
}

/** codex in this image: the version Bridge launches and the image pin. Never
 *  blocks the status page for long — a slow first probe reports as pending. */
export async function codexStatus(
  runtime: () => CodexRuntime = codexRuntime,
  env: NodeJS.ProcessEnv = process.env,
  waitMs = 3_000,
): Promise<CodexAvailability & { pinned: string | null }> {
  const pinned = env.BRIDGE_CODEX_VERSION || null
  const pending: CodexAvailability = { available: false, version: null, reason: 'checking codex…' }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<CodexAvailability>((resolve) => {
    timer = setTimeout(() => resolve(pending), waitMs)
  })
  try {
    return { ...(await Promise.race([runtime().availability(), timeout])), pinned }
  } finally {
    clearTimeout(timer)
  }
}
