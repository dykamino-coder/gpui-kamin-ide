/** Deterministic colour for a named session or agent (hash of the name -> palette index).
 *  The colour is a reference to a theme token, so the browser resolves it when it paints:
 *  a theme change repaints it without a render, and a render never makes the browser
 *  recompute styles, which is what reading the token's value did once per row. */

export const PALETTE_TOKENS = [
  '--accent-green',
  '--accent-yellow',
  '--accent-purple',
  '--accent-teal',
  '--accent-pink',
  '--accent-orange',
  '--accent-red',
  '--accent-sapphire',
  '--accent-blue-soft-2',  // lavender — distinct from user blue
  '--accent-maroon',
  '--text-muted-2',        // gray-blue
] as const

/** Resolve a stored pin colour. New entries are stored as CSS variable
 *  names (`--accent-pink`) so they re-resolve on theme change. Old
 *  entries are concrete hex values from the previous storage scheme —
 *  return them as-is so previously-pinned tabs keep working until the
 *  user re-picks. */
export function resolvePinnedColor(stored: string | null | undefined): string | null {
  if (!stored) return null
  if (stored.startsWith('--')) return `var(${stored})`
  return stored
}

const FALLBACKS = [
  '#a6e3a1', '#f9e2af', '#cba6f7', '#94e2d5', '#f5c2e7',
  '#fab387', '#f38ba8', '#74c7ec', '#b4befe', '#eba0ac', '#a6adc8',
]

function hashString(str: string): number {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0
  }
  return Math.abs(hash)
}

export function getAgentColor(name: string | undefined | null): string | null {
  if (!name || !name.trim()) return null
  const idx = hashString(name) % PALETTE_TOKENS.length
  return `var(${PALETTE_TOKENS[idx]!}, ${FALLBACKS[idx]!})`
}
