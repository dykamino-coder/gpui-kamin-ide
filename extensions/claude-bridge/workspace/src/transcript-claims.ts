import { queueRowIdentity, type QueueEntry } from '../../server/packages/submission-contract/index.js'

export const MAX_CLAIM_TABS = 500
export const MAX_CLAIM_ROWS = 10_000

// Keep short histories intact and share the remaining space among long chats.
// Only recent transcript row markers expire here. Submission IDs have their
// own duplicate barrier. Each chat lists the oldest matches first.
function trimClaims(sizes: number[], discard: (index: number, count: number) => void): void {
  if (sizes.reduce((sum, size) => sum + size, 0) <= MAX_CLAIM_ROWS) return
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[a] - sizes[b])
  let remaining = MAX_CLAIM_ROWS
  for (const [i, index] of order.entries()) {
    const keep = Math.min(sizes[index], Math.floor(remaining / (order.length - i)))
    if (keep < sizes[index]) discard(index, sizes[index] - keep)
    remaining -= keep
  }
}

// Native saves combine dormant and active chats. Never alter the dormant
// arrays: those chats may still be opened in the running process.
export function boundClaims(groups: [string, string[]][]): [string, string[]][] {
  const recent = groups.slice(-MAX_CLAIM_TABS)
  trimClaims(recent.map(([, rows]) => rows.length), (index, count) => {
    const [tab, rows] = recent[index]
    recent[index] = [tab, rows.slice(count)]
  })
  return recent
}

export class TranscriptClaims extends Map<string, Set<string>> {
  remember(tab: string, matches: readonly { entry: QueueEntry }[]): void {
    this.rememberIdentities(tab, matches.map(({ entry }) => queueRowIdentity(entry)))
  }

  rememberIdentities(tab: string, identities: readonly (string | undefined)[]): void {
    const rows = this.get(tab) ?? new Set<string>()
    for (const id of identities) if (id) rows.add(id)
    if (rows.size) this.set(tab, rows)
  }

  // Native tabs are restored individually, interleaved with new submissions.
  override set(tab: string, rows: Set<string>): this {
    this.delete(tab)
    super.set(tab, rows)
    if (this.size > MAX_CLAIM_TABS) this.delete(this.keys().next().value!)
    const groups = [...this.values()]
    trimClaims(groups.map(group => group.size), (index, count) => {
      const group = groups[index]
      for (const key of group) {
        group.delete(key)
        if (--count === 0) break
      }
    })
    return this
  }

  snapshot(): [string, string[]][] {
    return Array.from(this, ([id, rows]) => [id, [...rows]])
  }
}
