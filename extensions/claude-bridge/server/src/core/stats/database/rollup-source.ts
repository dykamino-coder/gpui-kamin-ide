// Where a statistics reader takes its rows from while the rollup is built and after.

import type { EngineFilter } from '../engine-filter'
import { BUILD_CHUNKS } from './rollup-build'
import { DERIVED, rollupSelect, sessionLiveSelect } from './rollup-select'

/** How far the rollup is. Written by rollup.ts and the schema check only. */
export const rollupState = { built: false, buildDone: 0, revision: 0 }
const bootNonce = Date.now().toString(36)

/** Changes with every write to the rollup; caches of its answers are keyed by it. */
export function rollupRevision(): string {
  return `${bootNonce}.${rollupState.revision}`
}
export function touchRollupRevision(): void {
  rollupState.revision++
}
export function rollupReady(): boolean {
  return rollupState.built
}

export interface RollupBuildStatus {
  ready: boolean
  done: number
  total: number
  pct: number
}
/** Progress of the one-time build. Until it is ready the dashboard answers with
 *  this status instead of scanning raw events on the request path. */
export function rollupBuildStatus(): RollupBuildStatus {
  const { built, buildDone } = rollupState
  const done = built ? BUILD_CHUNKS : buildDone
  return { ready: built, done, total: BUILD_CHUNKS, pct: Math.floor((done * 100) / BUILD_CHUNKS) }
}

/** Readers: the maintained table once built, else the same rows inline. */
export function derivedSource(table: keyof typeof DERIVED | 'stats_session_live', engine: EngineFilter = null): string {
  const { built } = rollupState
  if (built && !engine) return table
  if (built && table === 'stats_user_model') return `(SELECT * FROM ${table} WHERE engine = '${engine}')`
  const l1 = rollupSource(engine)
  return `(${table === 'stats_session_live' ? sessionLiveSelect(l1) : DERIVED[table].select(l1)})`
}

/** Level-1 source for readers (time windows at 15-minute grain). */
export function rollupSource(engine: EngineFilter = null): string {
  const source = rollupState.built ? 'stats_rollup' : `(${rollupSelect()})`
  return engine ? `(SELECT * FROM ${source} WHERE engine = '${engine}')` : source
}
