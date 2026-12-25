// The geometry of a line chart: where a value stands, which marks the axis has and how the line bends.

export interface Point {
  x: number
  y: number
}

/** Marks of a value axis from zero, in round steps; the last one is above the highest value. */
export function niceScale(maxVal: number): number[] {
  if (maxVal <= 0) return [0]
  const rough = maxVal / 4
  const pow = Math.pow(10, Math.floor(Math.log10(rough || 1)))
  const norm = rough / pow
  const step = norm <= 1 ? pow : norm <= 2 ? 2 * pow : norm <= 5 ? 5 * pow : 10 * pow
  const ticks: number[] = []
  for (let v = 0; v <= maxVal + step * 0.5; v += step) ticks.push(Math.round(v))
  if (ticks.length < 2) ticks.push(Math.round(step))
  if (ticks[ticks.length - 1]! <= maxVal) ticks.push(ticks[ticks.length - 1]! + Math.round(step))
  return ticks
}

/** A smooth line through the points that never goes below `yFloor`. */
export function smoothPath(pts: Point[], yFloor: number): string {
  if (pts.length === 0) return ''
  let d = `M${pts[0]!.x},${pts[0]!.y}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(i - 1, 0)]!
    const p1 = pts[i]!
    const p2 = pts[i + 1]!
    const p3 = pts[Math.min(i + 2, pts.length - 1)]!
    const t = 0.3
    const cp1y = Math.min(p1.y + (p2.y - p0.y) * t, yFloor)
    const cp2y = Math.min(p2.y - (p3.y - p1.y) * t, yFloor)
    d += ` C${p1.x + (p2.x - p0.x) * t},${cp1y} ${p2.x - (p3.x - p1.x) * t},${cp2y} ${p2.x},${p2.y}`
  }
  return d
}

/** The place of the value nearest to `target`. */
export function nearestIndex(values: number[], target: number): number {
  let nearest = 0
  for (let i = 1; i < values.length; i++) {
    if (Math.abs(values[i]! - target) < Math.abs(values[nearest]! - target)) nearest = i
  }
  return nearest
}
