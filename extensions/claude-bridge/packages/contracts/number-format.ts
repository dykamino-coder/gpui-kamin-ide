// How the pages of Bridge write numbers and names of models in a small place.

let compact: Intl.NumberFormat | undefined

/** 950, 1.2K, 12K, 3.4M. */
export const compactNumber = (n: number): string =>
  // Made on first use: the first formatter of a page loads the locale data.
  (compact ??= new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })).format(n)

/** 1 file, 2 files. */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** An hour of the day: 09:00. */
export const hourLabel = (hour: number | null): string =>
  hour === null ? '—' : `${String(hour).padStart(2, '0')}:00`

/** claude-opus-4-8-20250101 is Opus 4.8; a name of another kind stays. */
export function shortModel(model: string | null): string {
  if (!model) return '—'
  const [, family, major, minor] = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(model) ?? []
  if (!family) return model
  return `${family[0]!.toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? `.${minor}` : ''}`
}
