import { localDay } from '../../../utils/stats-local'

export function formatNum(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K'
  return n.toLocaleString('en-US')
}

export function formatHour(h: number | null): string {
  if (h == null) return '—'
  return `${String(h).padStart(2, '0')}:00`
}

export function shortModel(m: string | null): string {
  if (!m) return '—'
  // claude-opus-5-5 → Opus 5.5; claude-opus-4-8-20250101 → Opus 4.8 (старые логи)
  const match = m.match(/claude-(opus|sonnet|haiku|fable)-(\d+)-?(\d+)?/i)
  if (match) {
    const family = match[1]!.charAt(0).toUpperCase() + match[1]!.slice(1).toLowerCase()
    const ver = match[3] ? `${match[2]}.${match[3]}` : match[2]
    return `${family} ${ver}`
  }
  return m
}

export function formatDate(iso: string): string {
  return localDay(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** A label shown at a point of the window. */
export interface Hover { x: number; y: number; label: string }
export type OnHover = (hover: Hover | null) => void
