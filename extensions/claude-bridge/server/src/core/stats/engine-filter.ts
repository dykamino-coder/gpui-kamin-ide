// `?engine=` of the dashboard stats endpoints: all engines, or one of them.
// The value is whitelisted, so the SQL fragment is a literal, never user text.

import type { DashboardEngineId } from '../../shared/dashboard-engines'
import { ADMIN_ENGINES, isDashboardEngineId } from '../engine/engines'

export type EngineFilter = DashboardEngineId | null

export const ACCOUNTING_ENGINES: readonly DashboardEngineId[] = ADMIN_ENGINES.map((e) => e.id)

/** Unknown or missing value = all engines. */
export function parseEngineFilter(value: string | null | undefined): EngineFilter {
  return isDashboardEngineId(value) ? value : null
}

/** `AND <column> = '<engine>'` for a filter, '' for all engines. The column
 *  must already be engine-normalized (the accounting view coalesces NULL). */
export function engineClause(column: string, filter: EngineFilter): string {
  return filter ? ` AND ${column} = '${filter}'` : ''
}

/** Same for a column that may hold NULL (= Claude), e.g. api_errors.engine. */
export function nullableEngineClause(column: string, filter: EngineFilter): string {
  return filter ? ` AND COALESCE(${column}, 'claude') = '${filter}'` : ''
}
