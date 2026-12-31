import type { JSX, ComponentChildren } from 'preact'
import { Mark } from './Mark'

// The ONE loading visual — the same brand loader the KaminIDE shell draws for
// its panel skeletons and the chat switch cover: the shield over a thin
// running progress bar. Every panel-scale wait (boot
// restore, conversation load, console connect) renders THIS, so loading reads
// as one system state instead of a zoo of different placeholders.
//
// Only the bar moves, in steps (INC-2026-0001). The host composites each new
// CEF frame into a full window redraw, so a continuously animated loader kept
// the window at ~60 frames/s for the whole load (measured: 57 CEF frames/s).
// Nothing else moves, and `steps(12)` moves the bar ~10 times a second:
// between steps nothing changes, so Chromium sends no frame at all.

const STYLE = `
@keyframes kamin-sweep { 0% { transform:translateX(-100%) } 100% { transform:translateX(100%) } }
`

export function LoadingCue({ title, sub, pct, compact, age = 0, children }: {
  title: string
  sub?: string
  /** Determinate progress 0-100; omitted = indeterminate running bar. */
  pct?: number
  /** Smaller brand mark for tight surfaces (console overlay). */
  compact?: boolean
  /** How long the wait lasts already, ms: the bar goes on from there. */
  age?: number
  children?: ComponentChildren
}): JSX.Element {
  return (
    <>
      <style>{STYLE}</style>
      <Mark size={compact ? 40 : 60} />
      <span style="color:var(--text-muted);font-size:var(--fs-md);font-weight:500">
        {title}{pct !== undefined ? ` ${String(pct)}%` : ''}
      </span>
      <div style={`width:${compact ? '140' : '180'}px;height:3px;border-radius:999px;overflow:hidden;background:color-mix(in srgb, var(--text-primary) 8%, transparent)`}>
        {pct !== undefined ? (
          <div style={`width:${String(pct)}%;height:100%;background:var(--accent-primary);transition:width var(--transition-normal)`} />
        ) : (
          <div style={`width:100%;height:100%;background:linear-gradient(90deg, transparent, var(--accent-primary), transparent);animation:kamin-sweep var(--motion-spin) steps(12) ${-age}ms infinite`} />
        )}
      </div>
      {sub && (
        <span style="color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;max-width:240px;line-height:1.5">{sub}</span>
      )}
      {children}
    </>
  )
}
