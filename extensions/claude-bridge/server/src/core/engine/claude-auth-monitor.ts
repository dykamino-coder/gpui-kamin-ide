// Whether this Bridge server is signed in to Claude: one answer for all chats,
// asked of `claude auth status` and refreshed when the sign-in may have changed.
// A failed probe (timeout, missing CLI) is unknown, not signed out.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { within } from '@kamin/bridge-contracts/within'
import { eventBus } from '../events/bus'
import { debugLog, warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import { runClaudeAuthStatus, type ClaudeAuthResult } from './claude-auth-status'
import { observationTime } from './observation'

const timers = registeredTimers('core.engine.claude-auth-monitor')

export interface ClaudeAuthMonitorOptions {
  probe?: () => Promise<ClaudeAuthResult>
  now?: () => number
  ttlMs?: number
  /** Called when the known sign-in state changes (first answer included). */
  onChange?: (loggedIn: boolean) => void
}

/** Claude sign-in state of this server, cached for two minutes and refreshed
 *  at once when the credentials file changes (`claude login` / `logout`). */
export class ClaudeAuthMonitor {
  private last: { kind: 'summary' | 'full'; value: ClaudeAuthResult; at: number } | null = null
  private known: boolean | null = null
  private inflight: Promise<ClaudeAuthResult> | null = null
  private watcher: fs.FSWatcher | null = null
  private debounce: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly options: ClaudeAuthMonitorOptions = {}) {}

  /** Sign-in state without running the CLI; null until the first answer. */
  loggedIn(): boolean | null {
    return this.known
  }

  observedAt(): string | undefined {
    return this.last?.value.observedAt
  }

  /** Cached `claude auth status`; rejects when the CLI does not answer. */
  status(options: { fresh?: boolean } = {}): Promise<ClaudeAuthResult> {
    const now = this.options.now ?? Date.now
    const ttl = this.options.ttlMs ?? 2 * 60_000
    if (!options.fresh && this.last?.kind === 'full' && now() - this.last.at < ttl)
      return Promise.resolve(this.last.value)
    if (this.inflight) return this.inflight
    const run = (this.options.probe ?? runClaudeAuthStatus)()
    this.inflight = run.then(
      (value) => {
        this.inflight = null
        this.record(value, 'full')
        return this.last!.value
      },
      (error: unknown) => {
        this.inflight = null
        throw error
      },
    )
    return this.inflight
  }

  /** The state; a known one answers at once (a stale one is refreshed in the
   *  background), an unknown one waits at most `waitMs` for the CLI. */
  async loggedInWithin(waitMs: number): Promise<boolean | null> {
    if (this.known !== null) {
      if (!this.last || (this.options.now ?? Date.now)() - this.last.at >= (this.options.ttlMs ?? 2 * 60_000))
        void this.status().catch(() => undefined)
      return this.known
    }
    try {
      const value = await within(this.status(), waitMs, null, timers)
      return value ? value.loggedIn : this.known
    } catch {
      return this.known
    }
  }

  /** A sign-in seen elsewhere (startup or dashboard health check). */
  record(value: ClaudeAuthResult, kind: 'summary' | 'full' = 'summary'): void {
    // Health checks know only sign-in, not account metadata. Do not erase the
    // full probe or renew its TTL while the same sign-in is being observed.
    if (kind === 'summary' && this.last?.kind === 'full' && this.last.value.loggedIn === value.loggedIn) return
    const now = this.options.now ?? Date.now
    this.last = { kind, value: { ...value, observedAt: observationTime() }, at: now() }
    if (this.known === value.loggedIn) return
    this.known = value.loggedIn
    this.options.onChange?.(value.loggedIn)
  }

  /** Refreshes on any change of `~/.claude/.credentials.json`. */
  watch(home: string = process.env.HOME || os.homedir()): void {
    if (this.watcher) return
    const dir = path.join(home, '.claude')
    try {
      this.watcher = fs.watch(dir, (_event, name) => {
        if (name && String(name) !== '.credentials.json') return
        if (this.debounce) timers.clearTimeout(this.debounce)
        this.debounce = timers.setTimeout(() => {
          this.debounce = null
          void this.status({ fresh: true }).catch(() => undefined)
        }, 500)
        this.debounce.unref?.()
      })
      this.watcher.unref?.()
      this.watcher.on('error', () => this.unwatch())
    } catch (error) {
      debugLog('claude credentials watch unavailable', { dir, error: (error as Error).message })
    }
  }

  unwatch(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.debounce) timers.clearTimeout(this.debounce)
    this.debounce = null
  }
}

let shared: ClaudeAuthMonitor | null = null

/** The server's Claude sign-in monitor; a change is announced on the event bus. */
export function claudeAuth(): ClaudeAuthMonitor {
  if (!shared) {
    shared = new ClaudeAuthMonitor({
      onChange: (loggedIn) => {
        eventBus.emit('claude:account-updated', { engine: 'claude', loggedIn })
        if (loggedIn)
          void import('../server/utils/usage-capture')
            .then(async ({ captureUsage }) => {
              await captureUsage(true)
              eventBus.emit('claude:account-updated', { engine: 'claude', loggedIn })
            })
            .catch((error) => warnLog('Reading usage after sign-in failed', { err: String(error) }))
      },
    })
    const monitor = shared
    // Startup and dashboard health checks already run `claude auth status`.
    eventBus.on('health:updated', (event) => {
      const sdk = (event.data as { sdk?: unknown } | null)?.sdk
      if (sdk === true) monitor.record({ loggedIn: true })
      else if (sdk === false) void monitor.status({ fresh: true }).catch(() => undefined)
    })
    if (process.env.VITEST !== 'true') monitor.watch()
  }
  return shared
}

/** The CLI was refused mid-chat: an expired sign-in changes no file, so nothing else tells the other chats. */
export function claudeRequestFailed(error: string): void {
  if (error === 'authentication_failed')
    void claudeAuth()
      .status({ fresh: true })
      .catch(() => undefined)
}

/** Tests install their own monitor (a scripted `claude auth status`). */
export function setClaudeAuthForTests(monitor: ClaudeAuthMonitor | null): void {
  shared = monitor
}
