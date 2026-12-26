import type { UserSummary } from '../../services/api-client'

// Explicit, labelled sort. The order is frozen between data refreshes so rows
// never jump under the pointer; new users are appended, and a "Re-sort" button
// appears when fresh numbers would order the list differently.
export type SortMode = 'active' | 'tokens7d' | 'tokens30d' | 'tokensAll' | 'name'
export const SORT_LABELS: Record<SortMode, string> = {
  active: 'Active now',
  tokens7d: 'Tokens · 7 days',
  tokens30d: 'Tokens · 30 days',
  tokensAll: 'Tokens · all time',
  name: 'Name',
}
const SORT_KEY = 'dashboard.users.sort'

export function loadSort(): SortMode {
  try {
    const v = localStorage.getItem(SORT_KEY)
    if (v && v in SORT_LABELS) return v as SortMode
  } catch {
    /* storage blocked */
  }
  return 'active'
}

export function saveSort(mode: SortMode): void {
  try {
    localStorage.setItem(SORT_KEY, mode)
  } catch {
    /* storage blocked */
  }
}

export const totalTokens = (u: UserSummary) =>
  u.tokens.input + u.tokens.output + u.tokens.cacheRead + u.tokens.cacheCreation

function compareFor(mode: SortMode): (a: UserSummary, b: UserSummary) => number {
  const byName = (a: UserSummary, b: UserSummary) => a.userName.localeCompare(b.userName)
  const desc = (f: (u: UserSummary) => number) => (a: UserSummary, b: UserSummary) => f(b) - f(a) || byName(a, b)
  switch (mode) {
    case 'active':
      return (a, b) =>
        b.activeSessions - a.activeSessions || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || byName(a, b)
    case 'tokens7d':
      return desc((u) => u.periodTokens?.d7 ?? 0)
    case 'tokens30d':
      return desc((u) => u.periodTokens?.d30 ?? 0)
    case 'tokensAll':
      return desc(totalTokens)
    default:
      return byName
  }
}

export function sortedNames(list: UserSummary[], mode: SortMode): string[] {
  return [...list].sort(compareFor(mode)).map((u) => u.userName)
}
