// Each idle CLI costs about 170 MB. Sleep archives the transcript and releases
// the MCP endpoint while the chat stays open. On the next message the socket
// resumes the conversation with the same settings directory and launch config.
// New launch plugins replace a still-needed process once it is safe to stop.
// A process already due for idle or capacity eviction stays asleep instead.
//
// A ChatGPT chat also sleeps, releasing its thread until the next message.
// Otherwise the idle reaper ends it every half hour and the open tab immediately
// resumes it. The maxAwake limit counts only running CLI processes.
import fs from 'node:fs'
import os from 'node:os'
import { warnLog } from '../logging'
import { runningShellCount } from './commands'
import { mcpTasks } from './mcp-tasks'
import { hasInflightMcpCall } from './session-mcp-call'
import { sessionWork, type SessionWork } from './session-work'
import { sessions } from './session-core'
import type { PtySession } from '../types/pty'
import type { SleepReason } from '../logging/lifecycle-fields'
import { pluginReloadPending, pluginsPending } from './session-plugin-change'
import { boundSessionDeadline } from './session-policy'
import { sessionPolicyChanged } from './session-use'
import { eventBus } from '../events/bus'
import { runtimeCounter } from '../utils/runtime-counters'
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
  liveWork(session: PtySession): SessionWork | null
  childAlive(childId: string): boolean
}
const defaultDeps: BlockerDeps = {
  inflightCall: hasInflightMcpCall,
  workingTask: (owner) => mcpTasks.hasWorkingOwner(owner),
  runningShells: runningShellCount,
  liveWork: (session) => {
    const work = sessionWork(session)
    return work === undefined ? 'status-unknown' : work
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
  hibernate(reason: SleepReason): boolean
  pluginWait?(id: string, waiting: boolean): void
}
const handles = new Set<HibernationHandle>()
let stopPressure: (() => void) | undefined
runtimeCounter('hibernationHandles', () => handles.size)
runtimeCounter('hibernationPressureListeners', () => Number(!!stopPressure))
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
  let waiting: string | undefined
  const binding = boundSessionDeadline(handle.awakeSessionId, 'core.pty.session-hibernation', (session, now) => {
    const config = hibernationConfig()
    const pressure = config.maxAwake > 0 && !runsNoCli(session) && awakeClaudeCount() > config.maxAwake
    const idleMs = pressure ? Math.min(config.idleMs, config.evictIdleMs) : config.idleMs
    const pending = pluginsPending(session)
    const blocker = hibernationBlocker(session, now, pending ? 0 : idleMs)
    const blocked = (pending && !!blocker) || pluginReloadPending(session)
    if (blocked !== (waiting === session.id)) {
      waiting = blocked ? session.id : undefined
      handle.pluginWait?.(session.id, blocked)
    }
    if (!pending && config.idleMs <= 0) return
    const due = config.idleMs > 0 && now - session.lastActivityAt.getTime() >= idleMs
    if (!blocker) sleep({ handle, session }, !due ? 'plugin-change' : pressure ? 'capacity' : 'idle')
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
/** The chats that may sleep now, least recently used first. */
function candidates(now: number, minIdleMs: number): Candidate[] {
  const out: Candidate[] = []
  for (const handle of handles) {
    const id = handle.awakeSessionId()
    const session = id ? sessions.get(id) : undefined
    if (session && !hibernationBlocker(session, now, minIdleMs)) out.push({ handle, session })
  }
  return out.sort((a, b) => a.session.lastActivityAt.getTime() - b.session.lastActivityAt.getTime())
}
function sleep(candidate: Candidate, reason: SleepReason): boolean {
  try {
    return candidate.handle.hibernate(reason)
  } catch (err) {
    warnLog('Hibernation failed', { sessionId: candidate.session.id, error: String(err) })
    return false
  }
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

/** Before a wake or a new chat: keep the number of running CLIs within
 *  maxAwake by putting the least recently used idle chat to sleep. Never
 *  refuses — if nothing may sleep, the bound is exceeded rather than a user
 *  being turned away. */
export function makeRoomForOneMore(now = Date.now(), config = hibernationConfig()): void {
  if (config.idleMs <= 0 || config.maxAwake <= 0) return
  let excess = awakeClaudeCount() + 1 - config.maxAwake
  if (excess <= 0) return
  for (const candidate of candidates(now, config.evictIdleMs)) {
    // The bound counts CLI processes; a ChatGPT chat holds none.
    if (!runsNoCli(candidate.session) && sleep(candidate, 'capacity') && --excess <= 0) return
  }
}

// A CLI start costs about a second of CPU. Twenty chats woken at once would
// all take several seconds; a bounded pool lets the first ones through fast.
// A wake for a message someone already sent goes before a warm-up (the user
// is typing in a sleeping chat), and warm-ups never take the last slot, so a
// burst of them cannot hold up a waiting message. A queued warm-up whose
// message arrives is promoted in place (`ticket.urgent = true`).

export { promoteWake, wakePoolState, type WakeTicket } from './session-wake-pool'
import { acquireWakeSlot as acquireSlot, type WakeTicket } from './session-wake-pool'
export function acquireWakeSlot(
  limit = hibernationConfig().wakeConcurrency,
  ticket: WakeTicket = { urgent: true },
  signal?: AbortSignal,
): Promise<() => void> {
  return acquireSlot(limit, ticket, signal)
}
