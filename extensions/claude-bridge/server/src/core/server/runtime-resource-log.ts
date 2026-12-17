import { logger } from '../logger'
import type { runtimeDiagnostics } from './runtime-diagnostics'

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
      sessions: runtime.sessions.map(({ buffers, work, chunks }, index) => ({ index, buffers, work, chunks })),
    }),
  )
}
