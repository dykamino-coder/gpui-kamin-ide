import { isEngineUsageLine, lineEngine } from './engine-accounting.js'

interface Line {
  type?: unknown
  subtype?: unknown
  engine?: unknown
  uuid?: string | undefined
  parentUuid?: string | null | undefined
  sessionId?: string | undefined
  timestamp?: string | undefined
  usageKind?: unknown
}
export interface LegacyUsageState {
  previous?: Line | undefined
  contextBefore?: number
}

/** Old projectors wrote CHECKPOINT usage immediately before its boundary,
 * with the same chain parent, session and timestamp. Keep one record so the
 * classification also survives a reader checkpoint between these two lines.
 * An ambiguous old empty response has no proof of an assistant answer: its
 * tokens remain billable, but it must not establish response/context counts. */
export function legacyServiceUsage(state: LegacyUsageState, line: Line): string | undefined {
  const p = state.previous
  const service =
    p &&
    line.type === 'system' &&
    line.subtype === 'compact_boundary' &&
    lineEngine(p) === lineEngine(line) &&
    p.sessionId === line.sessionId &&
    p.parentUuid === line.parentUuid &&
    p.timestamp === line.timestamp
      ? p.uuid
      : undefined
  state.previous =
    isEngineUsageLine(line) && line.usageKind === undefined
      ? {
          type: line.type,
          subtype: line.subtype,
          engine: line.engine,
          uuid: line.uuid,
          sessionId: line.sessionId,
          parentUuid: line.parentUuid,
          timestamp: line.timestamp,
        }
      : undefined
  return service
}
