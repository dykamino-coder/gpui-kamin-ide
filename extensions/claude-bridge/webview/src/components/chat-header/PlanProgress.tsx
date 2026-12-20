import type { JSX } from 'preact'
import { activeTabId } from '../../signals/tabs'
import { activePlan } from '../../signals/plan'
import { replayProgressByTab } from '../../signals/replay-progress'

/** Compact "N/M tasks" badge in the header. Reads the shared `activePlan`
 *  signal so it stays in sync with the RightPanel (same ID resolution,
 *  same deleted-tombstone handling). A finished plan shows here as "done";
 *  it is not a toast (owner's rule, 18.12: toasts only where attention is needed). */
export function PlanProgress(): JSX.Element | null {
  // Hide the badge entirely during replay: the count is rebuilt from a growing
  // partial stream, so it appears/disappears and counts up through every past
  // task. Show it only once the transcript has settled (replay cleared to null).
  const tid = activeTabId.value
  if (tid && replayProgressByTab.value.get(tid) != null) return null

  const p = activePlan.value
  if (!p) return null

  const done = p.allDone
  const color = done ? 'var(--accent-green)' : p.inProgress > 0 ? 'var(--accent-yellow)' : 'var(--accent-primary)'
  const bg = done ? 'var(--tint-green-medium)' : p.inProgress > 0 ? 'var(--tint-yellow-medium)' : 'var(--tint-primary-medium)'

  return (
    <div
      data-tooltip={`Plan: ${p.completed}/${p.total} completed${p.inProgress > 0 ? ` · ${p.inProgress} in progress` : ''}`}
      style={`display:inline-flex;align-items:center;gap:6px;margin-left:10px;padding:4px 10px;border-radius:var(--radius-xs);background:${bg};color:${color};font-size:var(--fs-xs);font-weight:600;letter-spacing:0.02em`}
    >
      <i aria-hidden="true" class={done ? 'fas fa-check-double' : p.inProgress > 0 ? 'fas fa-circle-half-stroke' : 'fas fa-list-check'} style="font-size:11px" />
      <span style="font-variant-numeric:tabular-nums">
        {p.completed}/{p.total}
      </span>
      {done && <span style="text-transform:uppercase;font-size:var(--fs-xs);letter-spacing:0.05em">done</span>}
    </div>
  )
}
