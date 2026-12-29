import type { LayoutState } from './store'

type Reading = NonNullable<LayoutState['reading']>
type Place = NonNullable<Reading['places']>[number][1]
type Row = NonNullable<Place['anchor']>

function row(value: Row): boolean {
  return typeof value?.key === 'string' && value.key.length <= 512 && Number.isFinite(value.offset)
}

function span(value: Row['span']): boolean {
  return value === undefined || (Array.isArray(value) && value.length === 2 && value.every(Number.isSafeInteger) &&
    value[0] >= 0 && value[0] < value[1])
}

function place(value: Place, previous?: Place): boolean {
  if (typeof value?.atBottom !== 'boolean' || !Number.isFinite(value.scrollTop)) return false
  if (value.changedAt !== undefined && !Number.isFinite(value.changedAt)) return false
  if ((value.changedAt ?? 0) < (previous?.changedAt ?? 0)) return false
  const anchor = value.anchor
  if (!anchor) return true
  return row(anchor) && span(anchor.span) && (!anchor.below ||
    (Array.isArray(anchor.below) && anchor.below.length <= 3 && anchor.below.every(row)))
}

// A second window may have changed a different row since this page opened.
// Merge only the keys it touched, keeping the most recent choices last.
function merge<T>(old: [string, T][] = [], delta: [string, T][] | undefined,
  limit: number, valid: (value: T, previous?: T) => boolean): [string, T][] {
  if (!Array.isArray(delta) || !delta.length) return old
  const entries = new Map(old)
  for (const pair of delta.slice(-limit)) {
    if (!Array.isArray(pair)) continue
    const [key, value] = pair
    if (typeof key !== 'string' || key.length > 512 || !valid(value, entries.get(key))) continue
    entries.delete(key)
    entries.set(key, value)
  }
  return [...entries].slice(-limit)
}

export function mergeReading(old: Reading | undefined, patch: Reading | undefined, reset: boolean): Reading {
  return {
    places: merge(old?.places, patch?.places, 32, place),
    steps: reset ? [] : merge(old?.steps, patch?.steps, 5000, value => typeof value === 'boolean'),
  }
}

type Chat = { id: string; conversationId?: string }

// Native tabs can have new IDs after a restart. The page keys its choices
// by live tab, while storage can use the conversation across documents.
function changeKeys(layout: LayoutState, keyFor: (id: string) => string | undefined): LayoutState {
  const reading = layout.reading
  if (!reading) return layout
  const places: NonNullable<Reading['places']> = []
  const steps: NonNullable<Reading['steps']> = []
  if (Array.isArray(reading.places)) for (const pair of reading.places) {
    if (!Array.isArray(pair)) continue
    const id = keyFor(pair[0])
    if (id) places.push([id, pair[1]])
  }
  if (Array.isArray(reading.steps)) for (const pair of reading.steps) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string' || pair[0].length > 512) continue
    try {
      const [tab, row, part] = JSON.parse(pair[0])
      const id = keyFor(tab)
      if (id) steps.push([JSON.stringify([id, row, part]), pair[1]])
    } catch { /* Unrecognized key from an older page. */ }
  }
  return { ...layout, reading: { places, steps } }
}

export function forStorage(layout: LayoutState, chat: (id: string) => Chat | undefined): LayoutState {
  return changeKeys(layout, id => {
    if (typeof id !== 'string') return
    if (id.startsWith('chat:')) return id
    if (id.startsWith('tab:')) return id.slice(4)
    const tab = chat(id)
    return tab?.conversationId ? 'chat:' + tab.conversationId : tab?.id
  })
}

export function forTabs(layout: LayoutState, tabs: readonly Chat[], includeOwners = false): LayoutState {
  if (!layout.reading) return layout
  const keys = new Map<string, string>()
  for (const tab of tabs) {
    if (!tab.conversationId) keys.set(tab.id, tab.id)
    if (tab.conversationId) keys.set('chat:' + tab.conversationId, tab.id)
  }
  const result = changeKeys(layout, id => keys.get(id))
  if (includeOwners && result.reading) result.reading.owners = tabs.map(({ id, conversationId }) => ({ id, conversationId }))
  return result
}
