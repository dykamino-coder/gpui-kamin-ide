// Which app-server serves a CODEX_HOME: one for new threads, plus replaced ones
// that still serve theirs. A single process per home means a single writer of
// auth.json: codex refreshes the ChatGPT token in-process, so two processes
// sharing one home could race on the refresh token.
import type { CodexHost } from './codex-host'
import type { RetireReason } from './codex-host-contracts'
import { RestartHistory, type RestartPolicy } from './codex-restart-history'

/** How long a replaced app-server without threads waits before it closes. */
export const RETIRE_GRACE_MS = 30_000

/** One host per CODEX_HOME for new threads; concurrent acquirers share the
 *  same start. Dead hosts are restarted on the next acquire, within the
 *  restart policy. A replaced host keeps its threads until they detach. */
export class CodexHostRegistry {
  private readonly hosts = new Map<string, Promise<CodexHost>>()
  private readonly live = new Set<Promise<CodexHost>>() // includes pending replacements
  private stopping = false
  private readonly draining = new Map<string, Set<CodexHost>>()
  private readonly restarts: RestartHistory

  constructor(
    private readonly startHost: (home: string) => Promise<CodexHost>,
    policy: RestartPolicy = {},
  ) {
    this.restarts = new RestartHistory(policy)
  }

  acquire(home: string): Promise<CodexHost> {
    if (this.stopping) return Promise.reject(new Error('Codex is shutting down'))
    const existing = this.hosts.get(home)
    if (existing)
      return existing.then((host) => {
        if (!host.alive) return this.restart(home, existing)
        if (host.acceptsNewThreads) return host
        if (this.hosts.get(home) === existing) this.replace(home, RETIRE_GRACE_MS, 'buffer-overflow')
        return this.acquire(home)
      })
    const paused = this.restarts.paused(home)
    if (paused) return Promise.reject(paused)
    return this.launch(home)
  }

  /** A CLI sign-in can change accounts without updating the running app-server.
   *  Route new calls to a fresh host and retire the old one after its last thread. */
  replace(home: string, graceMs = RETIRE_GRACE_MS, reason: RetireReason = 'account-changed'): void {
    const current = this.hosts.get(home)
    if (!current) return
    this.hosts.delete(home)
    void current
      .then((host) => {
        if (!host.alive) return
        const set = this.draining.get(home) ?? new Set<CodexHost>()
        this.draining.set(home, set)
        set.add(host)
        host.onClose(() => {
          set.delete(host)
          if (set.size === 0 && this.draining.get(home) === set) this.draining.delete(home)
        })
        host.retire(graceMs, reason)
      })
      .catch(() => undefined)
  }

  private homeHosts(home: string, current: CodexHost): CodexHost[] {
    return [current, ...(this.draining.get(home) ?? [])]
  }

  private restart(home: string, stale: Promise<CodexHost>): Promise<CodexHost> {
    if (this.hosts.get(home) === stale) this.hosts.delete(home)
    return this.acquire(home)
  }

  private launch(home: string): Promise<CodexHost> {
    this.restarts.noteStart(home)
    const started = this.startHost(home).then((host) => {
      host.setPeers(() => this.homeHosts(home, host))
      host.onClose(() => {
        this.live.delete(started)
        if (host.crashed) this.restarts.noteCrash(home)
        if (this.hosts.get(home) === started) this.hosts.delete(home)
      })
      return host
    })
    this.hosts.set(home, started)
    this.live.add(started)
    started.catch(() => {
      this.live.delete(started)
      if (this.hosts.get(home) === started) this.hosts.delete(home)
    })
    return started
  }

  async closeAll({ shutdown = false } = {}): Promise<void> {
    if (shutdown) this.stopping = true
    const all = [...this.live]
    this.hosts.clear()
    this.draining.clear()
    await Promise.all(all.map((p) => p.then((h) => h.close()).catch(() => undefined)))
  }
}
