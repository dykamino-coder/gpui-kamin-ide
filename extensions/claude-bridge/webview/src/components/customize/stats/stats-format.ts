import { localDay } from '../../../utils/stats-local'

export function formatDate(iso: string): string {
  return localDay(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** A label shown at a point of the window. */
export interface Hover { x: number; y: number; label: string }
export type OnHover = (hover: Hover | null) => void
