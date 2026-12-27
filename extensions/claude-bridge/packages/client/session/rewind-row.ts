import type { BranchRow } from './active-branch.js'

/** The notice Bridge's module has Claude Code store at a `/rewind` (cli-mod/hooks/rewind.js),
 *  before any message follows it. */
const REWIND_ROW = 'kamin-bridge.rewind'

/** The first message a rewind dropped, when the row records one. */
export function rewoundFrom(row: BranchRow): string | undefined {
  if (row.type !== 'system' || row.pluginRow?.name !== REWIND_ROW) return undefined
  const from = (row.pluginRow.data as { from?: unknown } | null | undefined)?.from
  return typeof from === 'string' ? from : undefined
}

/** Each notice hangs on what the first dropped message was sent after, as the next message does.
 *  After a rewind to the start the CLI names its last row there, which was dropped. */
export function withRewinds<T extends BranchRow>(rows: readonly T[]): readonly T[] {
  if (!rows.some((row) => rewoundFrom(row) !== undefined)) return rows
  const parents = new Map<string, string | null | undefined>()
  for (const row of rows) if (row.uuid) parents.set(row.uuid, row.parentUuid)
  return rows.map((row) => {
    const from = rewoundFrom(row)
    return from !== undefined && parents.has(from) ? { ...row, parentUuid: parents.get(from) } : row
  })
}
