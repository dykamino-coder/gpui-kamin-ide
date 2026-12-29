// Shared look of the values in the row under the chat input (limits, context,
// cost): a word, a thin meter coloured by level, the number.

/** The height of one value, px; the row reserves it before any value arrives. */
export const CHIP_HEIGHT = 18

export const CHIP_STYLE = `
  display:inline-flex;align-items:center;gap:7px;min-width:0;flex:none;
  height:${CHIP_HEIGHT}px;box-sizing:border-box;
`

export const CHIP_LABEL_STYLE = 'color:var(--text-muted)'

export const METER_TRACK_STYLE =
  'position:relative;width:44px;height:4px;flex:none;border-radius:2px;overflow:hidden;background:var(--bg-surface)'

export function meterFillStyle(percent: number, color: string): string {
  const fill = Math.max(0, Math.min(100, percent))
  return `position:absolute;left:0;top:0;bottom:0;width:${fill}%;border-radius:2px;background:${color};transition:width var(--transition-slow)`
}
