import { ChildProcess } from 'node:child_process'
import { Socket } from 'node:net'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { getHeapStatistics } from 'node:v8'
import { WebSocket } from 'ws'
import { logger } from '../logger'
import type { PtySession } from '../types/pty'
import { sessionHookCount } from '../hooks/registry'
import { sessionChunkStats } from '../pty/chunk-stats'
import { activePtyCount } from '../pty/active-ptys'
import { ptyWorkDiagnostics } from '../pty/pty-work'
import { fileActivityCounts } from '../utils/file-activity'
import { periodicCounts, periodicIntervals } from '../utils/periodic-timers'
import { registeredTimerCounts } from '../utils/registered-timers'
import { runtimeCounterValues } from '../utils/runtime-counters'

// One native process-wide sampler, no per-session clock or JS callback.
// Intervals are shared by all health readers; cumulative ELU stays available.
const delay = monitorEventLoopDelay({ resolution: 100 })
delay.enable()
let previousLoop = performance.eventLoopUtilization()

/** Active handles are inspected only when health is requested, never on output.
 * Node exposes no public enumeration API. These are direct child-process handles,
 * not a recursive OS process-tree scan, and exclude PTY descendants. */
function activeHandles(): unknown[] {
  return (process as NodeJS.Process & { _getActiveHandles?: () => unknown[] })._getActiveHandles?.() ?? []
}

export function runtimeDiagnostics(sessions: readonly PtySession[], handles = activeHandles()) {
  const memory = process.memoryUsage()
  const heap = getHeapStatistics()
  const loop = performance.eventLoopUtilization()
  const interval = performance.eventLoopUtilization(loop, previousLoop)
  previousLoop = loop
  const loopDelay = {
    samples: delay.count,
    meanMs: delay.count ? delay.mean / 1e6 : 0,
    p50Ms: delay.count ? delay.percentile(50) / 1e6 : 0,
    p99Ms: delay.count ? delay.percentile(99) / 1e6 : 0,
    maxMs: delay.count ? delay.max / 1e6 : 0,
  }
  delay.reset()
  // During the reconnect grace period the CLI keeps a reference to the
  // previous socket. Only count live transports, once per shared connection.
  const sockets = new Set<WebSocket>()
  let running = 0
  let attached = 0
  let detached = 0
  for (const session of sessions) {
    if (session.state === 'running') running++
    if (session.detachedAt) detached++
    else if (session.ws?.readyState === WebSocket.OPEN) {
      sockets.add(session.ws)
      attached++
    }
  }
  return {
    memory: {
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      rss: memory.rss,
      external: memory.external,
      arrayBuffers: memory.arrayBuffers,
      nativeContexts: heap.number_of_native_contexts,
      detachedContexts: heap.number_of_detached_contexts,
    },
    eventLoop: {
      utilization: loop.utilization,
      activeMs: loop.active,
      idleMs: loop.idle,
      interval: { utilization: interval.utilization, activeMs: interval.active, idleMs: interval.idle },
      delay: loopDelay,
    },
    sockets: { sessionWebSockets: sockets.size, processSockets: handles.filter((h) => h instanceof Socket).length },
    timers: {
      ...registeredTimerCounts(),
      periodicByKind: periodicCounts(),
      periodicIntervals: periodicIntervals(),
      socketIdleDeadlines: handles.filter((h) => h instanceof Socket && h.timeout && h.timeout > 0).length,
    },
    files: fileActivityCounts(),
    ptys: activePtyCount(),
    structures: runtimeCounterValues(),
    children: { directHandles: handles.filter((h) => h instanceof ChildProcess).length },
    sessionCounts: { total: sessions.length, running, attached, detached },
    sessions: sessions.map((s) => ({
      id: s.id,
      chunks: sessionChunkStats(s) ?? null,
      hookHandlers: sessionHookCount(s.id),
      buffers: {
        outputLines: s.outputBuffer?.length ?? 0,
        // The existing counter counts UTF-16 code units, excluding line separators.
        outputUtf16Bytes: 2 * (s.outputBufferBytes ?? 0),
        webSocketQueuedBytes: !s.detachedAt && sockets.has(s.ws) ? (s.ws.bufferedAmount ?? 0) : 0,
      },
      work: ptyWorkDiagnostics(s.pty),
    })),
  }
}

const log = logger.child('runtime')

/** Explicit health probe only: numeric evidence without session IDs or user paths. */
export function logRuntimeResources(runtime: ReturnType<typeof runtimeDiagnostics>): void {
  const { memory, eventLoop, sockets, timers, files, ptys, structures, children, sessionCounts } = runtime
  log.info(
    JSON.stringify({
      memory,
      eventLoop,
      sockets,
      timers,
      files,
      ptys,
      structures,
      children,
      sessionCounts,
      sessions: runtime.sessions.map(({ buffers, work, chunks, hookHandlers }, index) => ({
        index,
        buffers,
        work,
        chunks,
        hookHandlers,
      })),
    }),
  )
}
