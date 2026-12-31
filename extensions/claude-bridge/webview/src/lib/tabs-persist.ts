import { signal } from '@preact/signals'
import type { TabInfo, PersistedTabState } from '@kamin/bridge-contracts/types'
import { tabs, pinnedTabs, tabOrder, topTabsOrder, ghostPinnedTabs } from '../signals/tabs'
import { ownErrors } from './own-errors'
import { tellOfPins } from './tabs-notice'
import { TabsAccountChanged, ensureSavedTabs, savedTabsRead, savedTabsWereRead } from './tabs-read'

const SAVE_DEBOUNCE_MS = 200
// A refused save is written again after these delays (the last one repeats)
// until the host confirms it; a newer change saves at once.
const SAVE_RETRY_MS = [2_000, 10_000, 30_000, 60_000]
let saveTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retries = 0

/** Pins and order on disk versus in this view. `dirty` counts changes, `saved`
 *  the newest change the host confirmed; while saved < dirty the layout shown
 *  is not yet durable. The errors are what the user was told. */
export const tabsPersistState = signal<{ dirty: number; saved: number; saveError: string | null; restoreError: string | null }>({
  dirty: 0, saved: 0, saveError: null, restoreError: null,
})

const update = (patch: Partial<typeof tabsPersistState.value>): void => {
  tabsPersistState.value = { ...tabsPersistState.peek(), ...patch }
}

/** The saved pins and order could not be read at start-up. */
export function failTabsRestore(reason: string): void {
  if (tabsPersistState.peek().restoreError === reason) return
  update({ restoreError: reason })
  tellOfPins('Pinned sessions and order were not restored', reason)
}

async function saveNow(): Promise<void> {
  const bridge = window.kaminBridge
  if (!bridge?.saveTabsState) return
  const version = tabsPersistState.peek().dirty
  let error: string | null = null
  try {
    await ensureSavedTabs(bridge, applyRestoredState)
    const snapshot = buildPersistedSnapshot(tabs.value, pinnedTabs.value, tabOrder.value)
    const result = await ownErrors(bridge).saveTabsState(snapshot) as { ok?: boolean; error?: string } | undefined
    if (result && result.ok === false) error = result.error || 'the host did not save it'
  } catch (e) {
    if (e instanceof TabsAccountChanged) return
    error = e instanceof Error ? e.message : String(e)
  }
  const state = tabsPersistState.peek()
  if (error === null) {
    retries = 0
    update({ saved: Math.max(state.saved, version), saveError: null })
    return
  }
  // One notice per failure episode; the state carries it until a save succeeds.
  if (state.saveError === null && (state.restoreError === null || savedTabsWereRead())) {
    tellOfPins('Pinned sessions and order are not saved', error)
  }
  update({ saveError: error })
  if (retryTimer) clearTimeout(retryTimer)
  const delay = SAVE_RETRY_MS[Math.min(retries++, SAVE_RETRY_MS.length - 1)]!
  retryTimer = setTimeout(() => {
    retryTimer = null
    const now = tabsPersistState.peek()
    if (now.saved < now.dirty) void saveNow()
  }, delay)
}

/** Mirror of `normalizeCwd` in SidebarTree.tsx: the tree groups by the same key. */
function normalizeCwdKey(cwd: string | undefined): string {
  return (cwd || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() || 'unknown'
}

function matchKey(tab: { conversationId?: string; cwd?: string; label?: string; sessionTitle?: string }): string {
  if (tab.conversationId) return `conv:${tab.conversationId}`
  return `cwd:${(tab.cwd || '').toLowerCase()}|title:${tab.sessionTitle || tab.label || ''}`
}

export function buildPersistedSnapshot(tabList: TabInfo[], pinned: Set<string>, order: Map<string, string[]>): PersistedTabState[] {
  const ordered: TabInfo[] = []
  const byFolder = new Map<string, TabInfo[]>()
  for (const t of tabList) {
    const key = normalizeCwdKey(t.cwd)
    if (!byFolder.has(key)) byFolder.set(key, [])
    byFolder.get(key)!.push(t)
  }
  for (const [folderKey, list] of byFolder.entries()) {
    const ids = order.get(folderKey)
    if (ids && ids.length > 0) {
      const idx = new Map<string, number>(ids.map((id, i) => [id, i]))
      list.sort((a, b) => (idx.get(a.id) ?? 1e9) - (idx.get(b.id) ?? 1e9) || a.createdAt.localeCompare(b.createdAt))
    } else {
      list.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    }
    ordered.push(...list)
  }
  const topIdx = new Map<string, number>(topTabsOrder.value.map((id, i) => [id, i]))
  const liveEntries: PersistedTabState[] = ordered.map((t, i) => ({
    id: t.id,
    engine: t.engine,
    ...(t.color && { color: t.color }),
    title: t.sessionTitle || t.label || '',
    cwd: t.cwd || '',
    conversationId: t.conversationId,
    pinned: pinned.has(t.id),
    order: i,
    topOrder: topIdx.get(t.id) ?? -1,
  }))
  // Include ghost pinned entries so sleeping pins survive restarts. Ghosts
  // never match any live tab's conversationId by definition.
  const liveConvs = new Set(liveEntries.map(e => e.conversationId).filter(Boolean))
  const ghosts = ghostPinnedTabs.value.filter(g => !g.conversationId || !liveConvs.has(g.conversationId))
  return [...liveEntries, ...ghosts]
}

/** Write a change that still waits for its moment now. */
export async function flushTabsState(): Promise<void> {
  if (!saveTimer) return
  clearTimeout(saveTimer)
  saveTimer = null
  await saveNow()
}

export function scheduleSaveTabsState(): void {
  update({ dirty: tabsPersistState.peek().dirty + 1 })
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void saveNow()
  }, SAVE_DEBOUNCE_MS)
}

/** Decorate the current host list, including tabs restored while the read
 *  was in flight. Unmatched pins stay available as sleeping tabs. */
export function applyRestoredState(persisted: PersistedTabState[]): void {
  const tabList = tabs.peek()
  // Pinned before the list was read: the person's too.
  const early = savedTabsWereRead() ? [] : [...pinnedTabs.peek()]
  savedTabsRead()
  if (tabsPersistState.peek().restoreError !== null) update({ restoreError: null })
  const colors = new Map<string, string>()
  const pinned = new Set<string>(early)
  const byConv = new Map<string, TabInfo>()
  const byFallback = new Map<string, TabInfo>()
  for (const t of tabList) {
    if (t.conversationId) byConv.set(t.conversationId, t)
    byFallback.set(matchKey(t), t)
  }
  const find = (p: PersistedTabState): TabInfo | undefined =>
    (p.conversationId ? byConv.get(p.conversationId) : undefined)
    ?? byFallback.get(matchKey({ conversationId: p.conversationId, cwd: p.cwd, sessionTitle: p.title }))
  // Folder ordering groups by cwd (lowercased) like SidebarTree grouping.
  const orderByFolder = new Map<string, Array<{ id: string; order: number }>>()
  const topEntries: Array<{ id: string; topOrder: number }> = []
  const ghosts: PersistedTabState[] = []
  for (const p of persisted) {
    const match = find(p)
    if (!match) {
      if (p.pinned) ghosts.push(p)
      continue
    }
    if (typeof p.topOrder === 'number' && p.topOrder >= 0) topEntries.push({ id: match.id, topOrder: p.topOrder })
    if (p.color && !match.color) colors.set(match.id, p.color)
    if (p.pinned) pinned.add(match.id)
    const folderKey = normalizeCwdKey(match.cwd)
    if (!orderByFolder.has(folderKey)) orderByFolder.set(folderKey, [])
    orderByFolder.get(folderKey)!.push({ id: match.id, order: p.order })
  }
  const orderMap = new Map<string, string[]>()
  for (const [k, list] of orderByFolder.entries()) {
    list.sort((a, b) => a.order - b.order)
    orderMap.set(k, list.map(x => x.id))
  }
  pinnedTabs.value = pinned
  tabOrder.value = orderMap
  // A drag orders every visible tab. A late read can place newcomers after
  // them, but must not undo the order already shown and about to be saved.
  const live = new Set(tabList.map(tab => tab.id))
  const order = new Set(topTabsOrder.peek().filter(id => live.has(id)))
  for (const entry of topEntries.sort((a, b) => a.topOrder - b.topOrder)) order.add(entry.id)
  topTabsOrder.value = [...order]
  ghostPinnedTabs.value = ghosts
  // Sync the `pinned` flag onto the tabs signal so SessionItem can read it.
  tabs.value = tabList.map(t => ({ ...t, color: t.color ?? colors.get(t.id), pinned: pinned.has(t.id) }))
}

/** When a pinned tab's session is closed server-side, snapshot it into the
 *  ghost list so it keeps rendering and the user can revive it by click. */
export function ghostifyClosedPinned(tab: TabInfo): void {
  const topIdx = new Map<string, number>(topTabsOrder.value.map((id, i) => [id, i]))
  const snap: PersistedTabState = {
    id: tab.id,
    engine: tab.engine,
    ...(tab.color && { color: tab.color }),
    title: tab.sessionTitle || tab.label || '',
    cwd: tab.cwd || '',
    conversationId: tab.conversationId,
    pinned: true,
    order: 0,
    topOrder: topIdx.get(tab.id) ?? -1,
  }
  // Dedupe by conversationId when possible, else by id.
  const cur = ghostPinnedTabs.value.filter(g =>
    snap.conversationId ? g.conversationId !== snap.conversationId : g.id !== snap.id,
  )
  ghostPinnedTabs.value = [...cur, snap]
  scheduleSaveTabsState()
}

/** When a fresh tab appears that matches a ghost's conversationId, reclaim:
 *  remove the ghost, pin the new tab id, carry over its topOrder slot. */
export function reclaimGhostIfMatch(tab: TabInfo): void {
  if (!tab.conversationId) return
  const ghosts = ghostPinnedTabs.value
  const match = ghosts.find(g => g.conversationId === tab.conversationId)
  if (!match) return
  ghostPinnedTabs.value = ghosts.filter(g => g !== match)
  const nextPinned = new Set(pinnedTabs.value)
  nextPinned.add(tab.id)
  pinnedTabs.value = nextPinned
  tabs.value = tabs.value.map(t => t.id === tab.id ? { ...t, color: t.color ?? match.color, pinned: true } : t)
  // Carry the top-strip slot over if it was placed.
  if (typeof match.topOrder === 'number' && match.topOrder >= 0) {
    const order = [...topTabsOrder.value.filter(id => id !== tab.id)]
    const insertAt = Math.min(match.topOrder, order.length)
    order.splice(insertAt, 0, tab.id)
    topTabsOrder.value = order
  }
  scheduleSaveTabsState()
}

/** Move `srcId` to the index of `dstId` in the top strip linear order.
 *  `after=true` drops the source AFTER the destination (right-half drop),
 *  `after=false` places it BEFORE (left-half drop, the default). */
export function moveTopTab(srcId: string, dstId: string, after = false): void {
  if (srcId === dstId) return
  const list = tabs.value
  if (!list.some(t => t.id === srcId) || !list.some(t => t.id === dstId)) return
  const existing = topTabsOrder.value
  const known = new Set(existing)
  const base = [...existing, ...list.map(t => t.id).filter(id => !known.has(id))]
  const srcIdx = base.indexOf(srcId)
  const dstIdx = base.indexOf(dstId)
  if (srcIdx < 0 || dstIdx < 0) return
  base.splice(srcIdx, 1)
  const newDstIdx = base.indexOf(dstId)
  const insertAt = newDstIdx < 0 ? dstIdx : (after ? newDstIdx + 1 : newDstIdx)
  base.splice(insertAt, 0, srcId)
  topTabsOrder.value = base
  scheduleSaveTabsState()
}

export function togglePinTab(tabId: string): void {
  const cur = new Set(pinnedTabs.value)
  if (cur.has(tabId)) cur.delete(tabId)
  else cur.add(tabId)
  pinnedTabs.value = cur
  tabs.value = tabs.value.map(t => t.id === tabId ? { ...t, pinned: cur.has(t.id) } : t)
  scheduleSaveTabsState()
}
