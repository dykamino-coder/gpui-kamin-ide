// What each engine does with the selected hook event, as the capability table
// says it (the editor passes the table's cells): the mode, and for every cell
// with a limit the limit itself, so an event that runs only in part, or not at
// all, never reads as supported.
import type { JSX } from 'preact'

export interface EngineHookSupport {
  /** The engine's display name. */
  engine: string
  mode: 'native' | 'bridge' | 'unavailable'
  source: string
  limit?: string
}

const labels = { native: 'Native', bridge: 'Bridge', unavailable: 'Unavailable' }

export function HookEventSupport({ cells }: { cells: readonly EngineHookSupport[] | null }): JSX.Element {
  if (!cells) return <>Unknown event</>
  return (
    <span aria-live="polite" style="display:flex;flex-direction:column;gap:4px">
      <span style="display:flex;flex-wrap:wrap;gap:4px 12px">
        {cells.map(cell => (
          <span key={cell.engine} title={cell.limit ?? cell.source}>
            {cell.engine} · {labels[cell.mode]}
            {cell.limit && cell.mode !== 'unavailable' ? ' (limited)' : ''}
          </span>
        ))}
      </span>
      {cells
        .filter(cell => cell.limit)
        .map(cell => (
          <span key={cell.engine} data-hook-limit={cell.engine}>
            {cell.engine}: {cell.limit}
          </span>
        ))}
    </span>
  )
}
