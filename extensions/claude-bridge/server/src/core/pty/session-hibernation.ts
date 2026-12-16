// ============================================================================
// Idle hibernation of Claude CLI processes.
//
// One CLI per open chat costs ~170 MB even at rest. A chat nobody used for a
// while gets its CLI stopped (the ordinary teardown: transcript archived, MCP
// endpoint released); the chat stays open in the client. The next message
// respawns the CLI with `--resume` from the same settings directory and launch
// config (session-ws.ts owns the per-socket half). The decision here only
// says *whether* a session may sleep; anything that still runs inside the
// process — a turn, a tool, an MCP task, a question to the user, a scheduled
// wakeup — keeps it awake.
//
// A ChatGPT (codex) chat sleeps the same way: its thread is let go and resumed
// by the next message. Kept awake, it was ended by the idle reaper instead,
// and the open client resumed it at once, every half hour, for as long as the
// tab stayed open. The awake bound (maxAwake) counts CLI processes only.
// ============================================================================
import fs from 'node:fs'
import os from 'node:os'
import { debugLog, infoLog, warnLog } from '../logging'
import { runningShellCount } from './commands'
import { mcpTasks } from './mcp-tasks'
import { hasInflightMcpCall } from './session-mcp-call'
import { sessionCliControl } from './session-cli-control'
import { sessions } from './session-core'
import type { PtySession } from '../types/pty'
import { boundSessionDeadline, sessionPolicyChanged } from './session-policy'
import { eventBus } from '../events/bus'
export interface HibernationConfig {
  /** Idle time before a chat's CLI is stopped; 0 turns hibernation off. */
  idleMs: number
  /** Upper bound on running Claude CLIs; 0 = no bound. When a wake would
   *  exceed it, the least recently used idle chat goes to sleep first. */
  maxAwake: number
  /** CLIs respawned at once; further wakes wait their turn, those with a
   *  message first. Defaults to the CPUs the server may use. */
  wakeConcurrency: number
  /** Shortest idle time for a chat evicted to honour maxAwake. */
  evictIdleMs: number
}
function envNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}
/** CPUs this process may use: the affinity mask, capped by a cgroup CPU quota
 *  (a container with `--cpus 4` on a 20-core host gets 4). */
export function cpuBudget(
  read: (path: string) => string = (path) => fs.readFileSync(path, 'utf8'),
  cores: number = os.availableParallelism(),
): number {
  let quota = Infinity
  try {
    const [max, period] = read('/sys/fs/cgroup/cpu.max').trim().split(/\s+/)
    if (max !== 'max' && Number(max) > 0 && Number(period) > 0) quota = Number(max) / Number(period)
  } catch {
    try {
      const max = Number(read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us').trim())
      const period = Number(read('/sys/fs/cgroup/cpu/cpu.cfs_period_us').trim())
      if (max > 0 && period > 0) quota = max / period
    } catch {
      // No cgroup limit readable: the affinity mask is the budget.
    }
  }
  return Math.max(1, Math.min(cores, Math.ceil(quota)))
}
let cachedCpuBudget: number | undefined
export function hibernationConfig(
  env: NodeJS.ProcessEnv = process.env,
  cpus: number = (cachedCpuBudget ??= cpuBudget()),
): HibernationConfig {
  return {
    idleMs: envNumber(env.BRIDGE_HIBERNATE_IDLE_MIN, 15) * 60_000,
    maxAwake: Math.floor(envNumber(env.BRIDGE_MAX_AWAKE_SESSIONS, 0)),
    // A CLI boot keeps about one core busy until it takes input.
    wakeConcurrency: Math.max(1, Math.floor(envNumber(env.BRIDGE_WAKE_CONCURRENCY, Math.max(2, cpus)))),
    evictIdleMs: envNumber(env.BRIDGE_HIBERNATE_EVICT_IDLE_S, 60) * 1000,
  }
}
/** A ScheduleWakeup keeps the chat awake until it fired and its turn began. */
export const SCHEDULED_WAKEUP_MARGIN_MS = 60_000
export type HibernationBlocker =
  | 'not-running'
  | 'detached'
  | 'subagent'
  | 'children'
  | 'mcp-call'
  | 'mcp-task'
  | 'background-shell'
  | 'elicitation'
  | 'turn'
  | 'submission'
  | 'status-unknown'
  | 'scheduled-wakeup'
  | 'recent'
export interface BlockerDeps {
  inflightCall(sessionId: string): boolean
  workingTask(owner: string): boolean
  runningShells(session: PtySession): number
  liveWork(session: PtySession): ReturnType<NonNullable<ReturnType<typeof sessionCliControl>>['liveWork']>
  childAlive(childId: string): boolean
}
const defaultDeps: BlockerDeps = {
  inflightCall: hasInflightMcpCall,
  workingTask: (owner) => mcpTasks.hasWorkingOwner(owner),
  runningShells: runningShellCount,
  // null from liveWork() means idle; only a missing control is unknown.
  liveWork: (session) => {
    // A ChatGPT chat has no CLI: its thread binding knows what runs.
    if (session.agentInput?.liveWork) return session.agentInput.liveWork()
    const control = sessionCliControl(session)
    return control ? control.liveWork() : 'status-unknown'
  },
  childAlive: (id) => {
    const child = sessions.get(id)
    return !!child && child.state !== 'exited'
  },
}
/** Why `session` must stay awake now, or null when it may hibernate. */
export function hibernationBlocker(
  session: PtySession,
  now: number,
  minIdleMs: number,
  deps: BlockerDeps = defaultDeps,
): HibernationBlocker | null {
  if (session.state !== 'running' || session.teardown || session.isRestarting || session.hibernating)
    return 'not-running'
  if (session.detachGraceTimer || session.detachedAt) return 'detached'
  if (session.isSubAgent) return 'subagent'
  if (session.childSessions.some((id) => deps.childAlive(id))) return 'children'
  if (deps.inflightCall(session.id)) return 'mcp-call'
  if (session.mcpEndpoint && deps.workingTask(session.mcpEndpoint.id)) return 'mcp-task'
  if (deps.runningShells(session) > 0) return 'background-shell'
  if (session.pendingElicitations.size > 0) return 'elicitation'
  const work = deps.liveWork(session)
  if (work) return work
  if (session.scheduledWakeupAt && now < session.scheduledWakeupAt + SCHEDULED_WAKEUP_MARGIN_MS)
    return 'scheduled-wakeup'
  if (now - session.lastActivityAt.getTime() < minIdleMs) return 'recent'
  return null
}
// ── Per-socket handles ──────────────────────────────────────────────────────
// session-ws registers one handle per client socket. Its idle deadline asks it to
// put its chat to sleep; only the socket knows how to wake it again.
export interface HibernationHandle {
  /** The awake session bound to this socket, if any. */
  awakeSessionId(): string | null
  /** Stop the CLI; false when the socket is busy (startup, switch) or gone. */
  hibernate(): boolean
}
const handles = new Set<HibernationHandle>()
let lastBlockedPicture = ''
let stopPressure: (() => void) | undefined
export function registerHibernationHandle(handle: HibernationHandle) {
  handles.add(handle)
  stopPressure ??= eventBus.on('session:created', () => {
    const { idleMs, maxAwake } = hibernationConfig()
    if (idleMs <= 0 || maxAwake <= 0 || awakeClaudeCount() <= maxAwake) return
    for (const member of handles) {
      const id = member.awakeSessionId()
      if (id) sessionPolicyChanged(id)
    }
  })
  const binding = boundSessionDeadline(handle.awakeSessionId, 'core.pty.session-hibernation', (session, now) => {
    const config = hibernationConfig()
    if (config.idleMs <= 0) return
    const idleMs =
      config.maxAwake > 0 && !runsNoCli(session) && awakeClaudeCount() > config.maxAwake
        ? Math.min(config.idleMs, config.evictIdleMs)
        : config.idleMs
    const blocker = hibernationBlocker(session, now, idleMs)
    if (!blocker) sleep({ handle, session })
    else if (blocker === 'recent') return session.lastActivityAt.getTime() + idleMs
    else if (blocker === 'scheduled-wakeup') return session.scheduledWakeupAt! + SCHEDULED_WAKEUP_MARGIN_MS
  })
  return Object.assign(
    () => {
      handles.delete(handle)
      if (!handles.size) {
        stopPressure?.()
        stopPressure = undefined
      }
      binding()
    },
    { refresh: binding.refresh },
  )
}
interface Candidate {
  handle: HibernationHandle
  session: PtySession
}
function candidates(now: number, minIdleMs: number, deps: BlockerDeps, blocked?: Map<string, number>): Candidate[] {
  const out: Candidate[] = []
  for (const handle of handles) {
    const id = handle.awakeSessionId()
    const session = id ? sessions.get(id) : undefined
    if (!session) continue
    const blocker = hibernationBlocker(session, now, minIdleMs, deps)
    if (blocker) {
      if (blocker !== 'recent') blocked?.set(blocker, (blocked.get(blocker) ?? 0) + 1)
      continue
    }
    out.push({ handle, session })
  }
  // Least recently used first.
  return out.sort((a, b) => a.session.lastActivityAt.getTime() - b.session.lastActivityAt.getTime())
}
function sleep(candidate: Candidate): boolean {
  try {
    return candidate.handle.hibernate()
  } catch (err) {
    warnLog('Hibernation failed', { sessionId: candidate.session.id, error: String(err) })
    return false
  }
}
/** One sweep: idle chats past the threshold sleep; then, if more CLIs run
 *  than allowed, the least recently used idle ones follow. */
export function sweepIdleSessions(
  now = Date.now(),
  config = hibernationConfig(),
  deps: BlockerDeps = defaultDeps,
): number {
  if (config.idleMs <= 0) return 0
  let slept = 0
  const blocked = new Map<string, number>()
  for (const candidate of candidates(now, config.idleMs, deps, blocked)) if (sleep(candidate)) slept++
  // Idle chats kept awake by live work, logged when the picture changes: the
  // answer to "why does this chat not sleep" without a debug build.
  const picture = [...blocked]
    .sort()
    .map(([k, n]) => `${k}=${n}`)
    .join(' ')
  if (picture !== lastBlockedPicture) {
    lastBlockedPicture = picture
    if (picture) infoLog('Hibernation: idle chats kept awake', { blockers: picture })
  }
  if (config.maxAwake > 0) slept += evict(awakeClaudeCount() - config.maxAwake, now, config, deps)
  if (slept) debugLog('Hibernation sweep', { slept, awake: awakeClaudeCount() })
  return slept
}
/** A chat whose driver runs no CLI process: its input goes to a thread
 *  binding (agentInput), as a ChatGPT chat's does. */
const runsNoCli = (s: PtySession) => !!s.agentInput
/** Running CLI processes (Claude, agy, …): what maxAwake bounds. */
function awakeClaudeCount(): number {
  let n = 0
  for (const s of sessions.values()) if (!runsNoCli(s) && !s.teardown && !s.hibernating) n++
  return n
}

function evict(excess: number, now: number, config: HibernationConfig, deps: BlockerDeps): number {
  let slept = 0
  if (excess <= 0) return 0
  for (const candidate of candidates(now, config.evictIdleMs, deps)) {
    if (slept >= excess) break
    // The bound counts CLI processes; a ChatGPT chat holds none.
    if (runsNoCli(candidate.session)) continue
    if (sleep(candidate)) slept++
  }
  return slept
}

/** Before a wake or a new chat: keep the number of running CLIs within
 *  maxAwake by putting the least recently used idle chat to sleep. Never
 *  refuses — if nothing may sleep, the bound is exceeded rather than a user
 *  being turned away. */
export function makeRoomForOneMore(now = Date.now(), config = hibernationConfig()): void {
  if (config.idleMs <= 0 || config.maxAwake <= 0) return
  evict(awakeClaudeCount() + 1 - config.maxAwake, now, config, defaultDeps)
}

// ── Wake pool ────────────────────────────────────────────────────────────────
// A CLI start costs about a second of CPU. Twenty chats woken at once would
// all take several seconds; a bounded pool lets the first ones through fast.
// A wake for a message someone already sent goes before a warm-up (the user
// is typing in a sleeping chat), and warm-ups never take the last slot, so a
// burst of them cannot hold up a waiting message. A queued warm-up whose
// message arrives is promoted in place (`ticket.urgent = true`).

export interface WakeTicket {
  urgent: boolean
}

interface Waiter {
  ticket: WakeTicket
  limit: number
  grant: () => void
}

let wakeActive = 0
const wakeQueue: Waiter[] = []

function mayStart(ticket: WakeTicket, limit: number): boolean {
  return wakeActive < (ticket.urgent || limit < 2 ? limit : limit - 1)
}

function grantNext(): void {
  for (;;) {
    let index = wakeQueue.findIndex((w) => w.ticket.urgent && mayStart(w.ticket, w.limit))
    if (index < 0) index = wakeQueue.findIndex((w) => mayStart(w.ticket, w.limit))
    if (index < 0) return
    wakeQueue.splice(index, 1)[0]!.grant()
  }
}

export function acquireWakeSlot(
  limit = hibernationConfig().wakeConcurrency,
  ticket: WakeTicket = { urgent: true },
): Promise<() => void> {
  return new Promise((resolve) => {
    const grant = () => {
      wakeActive++
      let released = false
      resolve(() => {
        if (released) return
        released = true
        wakeActive--
        grantNext()
      })
    }
    wakeQueue.push({ ticket, limit, grant })
    grantNext()
  })
}

/** A queued warm-up became urgent: let it through if a slot is free. */
export function promoteWake(ticket: WakeTicket): void {
  if (ticket.urgent) return
  ticket.urgent = true
  grantNext()
}

/** Test hook: the pool's current occupancy. */
export function wakePoolState(): { active: number; queued: number } {
  return { active: wakeActive, queued: wakeQueue.length }
}
