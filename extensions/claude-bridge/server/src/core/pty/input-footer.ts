import type { InputSurface } from './input-surface-owner'

interface Box {
  top: number
  bottom: number
  footerRows: number[]
}

/** A CLI can change who takes the keys without redrawing either rule of
 * the editor. Never infer an idle return from a standalone or clipped panel. */
export function footerChanged(
  facts: InputSurface,
  box: Box | undefined,
  next: Box & Pick<InputSurface, 'kind'>,
  painted: ReadonlySet<number>,
): boolean {
  if (!box || box.top !== next.top || box.bottom !== next.bottom) return false
  const below = (region: Box) => region.footerRows.length > 0 && region.footerRows[0]! > region.bottom
  if (!below(box) || !below(next)) return false
  if (next.kind === 'panel') {
    // A paste can repaint the draft and erase the old hint first. The
    // controls under that draft still take Enter, even in a partial frame.
    return next.footerRows.some((row) => painted.has(row))
  }
  if (!next.footerRows.every((row) => painted.has(row))) return false
  // Erasing and restoring the status can take separate terminal writes.
  if (facts.kind === 'panel') return !painted.has(box.top) && !painted.has(box.bottom)
  if (!facts.complete) return false
  // Busy status alone proves a busy input target, never an idle return.
  return (
    (facts.kind === 'composer' || facts.kind === 'busy') &&
    next.kind === 'busy' &&
    next.footerRows.join() === box.footerRows.join() &&
    [...painted].every((row) => row < next.top || row > next.bottom)
  )
}
