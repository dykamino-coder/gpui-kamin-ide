/** Work one session's terminal model did for its PTY output, for the runtime
 * diagnostics (server/runtime-diagnostics.ts). Plain counters updated in
 * place: keeping them on costs no allocation per chunk. */
export interface ChunkStats {
  /** PTY output chunks the session's screen model parsed. */
  chunks: number
  /** Main-thread time in the screen's chunk handling (after xterm parsed it). */
  handlingMs: number
  screenSamples: number
  outputChunks: number
  outputSamples: number
  outputHandlingMs: number
  /** Visible rows the screen model read back from the emulator. */
  screenRows: number
  /** Rows a command-refusal detector read; zero while no command is pending. */
  refusalRows: number
}

/** Each live session's counters, read by the diagnostics for every session. */
const bySession = new WeakMap<object, ChunkStats>()

/** Counters for a session's screen; one made before the session object
 * exists is attached to it with `trackChunkStats`. */
export function chunkStats(session?: object): ChunkStats {
  const stats = {
    chunks: 0,
    handlingMs: 0,
    screenSamples: 0,
    outputChunks: 0,
    outputSamples: 0,
    outputHandlingMs: 0,
    screenRows: 0,
    refusalRows: 0,
  }
  if (session) bySession.set(session, stats)
  return stats
}

export function trackChunkStats(session: object, stats: ChunkStats): void {
  bySession.set(session, stats)
}

export function sessionChunkStats(session: object): ChunkStats | undefined {
  return bySession.get(session)
}

/** One closure per subscription, no objects or clock reads on unsampled chunks.
 * Measures the shared synchronous output pipeline, including detached output.
 * Emulator completion is asynchronous and is measured separately by its owner. */
export function measuredOutput(session: object, consume: (data: string) => void): (data: string) => void {
  const stats = sessionChunkStats(session) ?? chunkStats(session)
  return (data) => {
    const sample = (stats.outputChunks++ & 63) === 0
    const start = sample ? performance.now() : 0
    try {
      consume(data)
    } finally {
      if (sample) {
        stats.outputSamples++
        stats.outputHandlingMs += performance.now() - start
      }
    }
  }
}
