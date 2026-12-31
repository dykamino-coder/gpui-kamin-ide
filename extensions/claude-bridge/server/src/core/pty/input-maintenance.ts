// Commands Bridge itself gives the CLI, such as reloading its skills. They wait
// for a prompt nobody uses, a newer request replaces the one waiting under the
// same key, and a request leaves the list only when its Enter reached the CLI.
import type { PtySession } from '../types/pty'
import { recordSkillsMaintenance } from '../sync/skills-reload-telemetry'
import type { ReloadReason, SkillsReloadContext, SkillsReloadEvent } from '../sync/skills-reload-telemetry'
import { registeredTimers } from '../utils/registered-timers'
import { inputActivity } from './input-activity'
import { maintenanceEntered } from './maintenance-rows'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.input-maintenance')

/** Older clients send Ctrl+U right before a message: maintenance must not take
 *  the prompt between the two. */
const QUIET_MS = 300
const RETRY_MS = 1000

/** The only maintenance the skills diagnostics follow. */
const TELEMETRY_KEY = 'reload-skills'

export interface MaintenanceRequest {
  text: string
  telemetry?: SkillsReloadContext
  overlayRefreshed?: boolean
  /** Asked right before the command is typed: false withdraws it. */
  beforeSubmit?: () => boolean | void
  submitted?: () => void
  /** Frees what the request holds, however it ends. */
  dispose?: () => void
}

/** A request on its way to the CLI. */
export interface MaintenanceJob {
  key: string
  text: string
  revision: number
  queuedAt: number
  telemetry?: SkillsReloadContext
  reason?: ReloadReason
}

interface Pending extends MaintenanceRequest {
  revision: number
  queuedAt: number
}

type PromptUse = Exclude<SkillsReloadEvent['blockedBy'], 'input-quiet' | 'ready' | undefined>

interface MaintenanceHost {
  input(): { promptReady: boolean; rawInputDirty: boolean; activeKind: string | null; queuedSubmissions: number }
  preparing(): boolean
  lastKeyAt(): number
  start(job: MaintenanceJob): void
}

export class InputMaintenance {
  private readonly pending = new Map<string, Pending>()
  private readonly disposals: Array<() => void> = []
  /** Command output can arrive long after the input transaction ended. */
  ownsLine = false
  private revision = 0
  private retryAt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposalTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly session: PtySession,
    private readonly host: MaintenanceHost,
  ) {}

  get keys(): string[] {
    return [...this.pending.keys()]
  }

  request(key: string, request: MaintenanceRequest): void {
    const revision = ++this.revision
    const queuedAt = Date.now()
    const telemetry = key === TELEMETRY_KEY ? request.telemetry : undefined
    const previous = this.pending.get(key)
    this.pending.set(key, { ...request, telemetry, revision, queuedAt })
    if (previous) this.retire(previous)
    const quiet = this.host.lastKeyAt() + QUIET_MS > queuedAt
    recordSkillsMaintenance(telemetry, this.session.id, 'queued', revision, queuedAt, {
      blockedBy: this.promptUse() ?? (quiet ? 'input-quiet' : 'ready'),
      coalesced: !!previous,
      overlayRefreshed: request.overlayRefreshed,
    })
    this.schedule()
  }

  /** Something that keeps the prompt changed. */
  schedule(reason: ReloadReason = 'sync-ready'): void {
    inputActivity(this.session)
    if (!this.canRun()) return this.stop()
    if (this.timer) return
    const delay = Math.max(0, this.host.lastKeyAt() + QUIET_MS - Date.now(), this.retryAt - Date.now())
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.canRun()) this.runNext(reason)
    }, delay)
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** The command did not reach the CLI: not again at once. */
  holdOff(): void {
    this.retryAt = Date.now() + RETRY_MS
  }

  started(job: MaintenanceJob): void {
    this.record(job, 'started')
  }

  /** Enter was written: this, not a timer or a cancellation, carries out the request. */
  entered(job?: MaintenanceJob): void {
    this.ownsLine = !!job
    maintenanceEntered(this.session, job?.text)
    if (!job) return
    const pending = this.pending.get(job.key)
    if (pending?.revision === job.revision) {
      this.pending.delete(job.key)
      pending.submitted?.()
      this.retire(pending)
    }
    this.record(job, 'enter-written')
  }

  clear(): void {
    maintenanceEntered(this.session)
    this.stop()
    const abandoned = [...this.pending.values()]
    this.pending.clear()
    for (const pending of abandoned) {
      this.retire(pending)
      this.record({ ...pending, reason: 'teardown' }, 'cancelled')
    }
  }

  private promptUse(): PromptUse | undefined {
    if (this.session.state !== 'running') return 'not-running'
    if (this.session.detachedAt) return 'detached'
    const input = this.host.input()
    if (!input.promptReady) return 'prompt-not-ready'
    if (input.rawInputDirty) return 'raw-input'
    if (input.activeKind) return 'submission-active'
    return input.queuedSubmissions ? 'user-queue' : undefined
  }

  private canRun(): boolean {
    return this.pending.size > 0 && this.disposals.length === 0 && !this.promptUse() && !this.host.preparing()
  }

  private runNext(reason: ReloadReason): void {
    const [key, pending] = this.pending.entries().next().value!
    let wanted: boolean
    try {
      wanted = pending.beforeSubmit?.() !== false
    } catch {
      this.holdOff()
      return this.schedule(reason)
    }
    if (!wanted) {
      this.pending.delete(key)
      this.retire(pending)
      return this.schedule(reason)
    }
    this.retryAt = 0
    const { text, revision, queuedAt, telemetry } = pending
    this.host.start({ key, text, revision, queuedAt, telemetry, reason })
  }

  private record(job: Omit<MaintenanceJob, 'key'>, stage: 'started' | 'enter-written' | 'cancelled'): void {
    const { telemetry, revision, queuedAt, reason } = job
    recordSkillsMaintenance(telemetry, this.session.id, stage, revision, queuedAt, { reason })
  }

  /** A request keeps what it holds until freeing it succeeds, also after it was
   *  replaced or its session ended. */
  private retire({ dispose }: Pending): void {
    if (!dispose) return
    this.disposals.push(dispose)
    this.dispose()
  }

  private dispose(): void {
    if (this.disposalTimer) return
    while (this.disposals.length) {
      try {
        this.disposals[0]!()
        this.disposals.shift()
      } catch {
        this.disposalTimer = setTimeout(() => {
          this.disposalTimer = null
          this.dispose()
          this.schedule()
        }, RETRY_MS)
        this.disposalTimer.unref?.()
        return
      }
    }
  }
}
