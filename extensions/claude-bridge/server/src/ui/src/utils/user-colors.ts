// Keep each user's stable hue in the list and chart, including SVG gradient stops.
// Interpolate the page accents so users between two anchors still have distinct tones.
const wheel = [
  [0, 'red'],
  [30, 'orange'],
  [60, 'yellow'],
  [120, 'green'],
  [180, 'cyan'],
  [240, 'blue'],
  [275, 'purple'],
  [360, 'red'],
] as const

export function userColor(name: string): string {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619)
  const hue = (h >>> 0) % 360
  const next = wheel.findIndex(([angle]) => angle > hue)
  const [start, left] = wheel[next - 1]!
  const [end, right] = wheel[next]!
  const amount = Math.round((100 * (end - hue)) / (end - start))
  const tone = `color-mix(in srgb, var(--accent-${left}) ${amount}%, var(--accent-${right}))`
  // The small legend labels need more contrast than an accent dot, especially on light paper.
  return `color-mix(in srgb, ${tone} 85%, var(--text-primary))`
}
