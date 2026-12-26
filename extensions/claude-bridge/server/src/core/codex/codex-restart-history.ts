// When a crashed app-server may be started again, per CODEX_HOME.
export class CodexRestartPausedError extends Error {
  constructor(
    readonly crashes: number,
    readonly until: number,
  ) {
    super(
      `the codex app-server crashed ${crashes} times in a row; restarts are paused until ${new Date(until).toISOString().slice(11, 16)} UTC`,
    )
    this.name = 'CodexRestartPausedError'
  }
}

/** When a crashed app-server may be started again. Defaults follow the agent
 *  driver's field data: a crash within 2 min of its start twice in a row is a
 *  crash storm (84 empty restarts in one night), and so is any 5 crashes in
 *  10 min; both pause restarts for 5 min instead of looping. */
export interface RestartPolicy {
  now?: () => number
  stormMs?: number
  stormCrashes?: number
  windowMs?: number
  maxCrashes?: number
  cooldownMs?: number
}

export class RestartHistory {
  private readonly homes = new Map<
    string,
    { startedAt: number; crashes: number[]; quick: number; pausedUntil: number }
  >()

  constructor(private readonly policy: RestartPolicy) {}

  private now(): number {
    return (this.policy.now ?? Date.now)()
  }

  /** The reason not to start an app-server for this home now, if there is one. */
  paused(home: string): CodexRestartPausedError | undefined {
    const h = this.homes.get(home)
    return h && h.pausedUntil > this.now() ? new CodexRestartPausedError(h.crashes.length, h.pausedUntil) : undefined
  }

  noteStart(home: string): void {
    const prior = this.homes.get(home)
    this.homes.set(home, {
      startedAt: this.now(),
      crashes: prior?.crashes ?? [],
      quick: prior?.quick ?? 0,
      pausedUntil: 0,
    })
  }

  noteCrash(home: string): void {
    const now = this.now()
    const h = this.homes.get(home)
    if (!h) return
    const windowMs = this.policy.windowMs ?? 10 * 60_000
    h.crashes = [...h.crashes.filter((at) => now - at < windowMs), now]
    h.quick = now - h.startedAt < (this.policy.stormMs ?? 2 * 60_000) ? h.quick + 1 : 0
    if (h.quick >= (this.policy.stormCrashes ?? 2) || h.crashes.length >= (this.policy.maxCrashes ?? 5)) {
      h.pausedUntil = now + (this.policy.cooldownMs ?? 5 * 60_000)
    }
  }
}
