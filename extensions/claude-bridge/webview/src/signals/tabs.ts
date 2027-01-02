import { mintTabId, TabSwitchOrder } from '@kamin/bridge-browser-client/tab-open'
import { computed, signal } from '@preact/signals'
import type { KaminBridgeApi, TabInfo, PersistedTabState } from '@kamin/bridge-contracts/types'

export const tabs = signal<TabInfo[]>([])
export const activeTabId = signal<string | null>(null)
export const activeResumeMissing = computed(() => {
  const id = activeTabId.value
  return !!id && tabs.value.find(tab => tab.id === id)?.resumeNotFound === true
})

/** The title of the ACTIVE session, a narrow part of the wide `tabs`. Every bubble
 *  colours its frame by the session, and would render again on ANY write to `tabs`
 *  (a connection that flickers, a retry counter). This changes only with the
 *  title or the active tab. */
export const activeSessionTitle = computed<string | undefined>(() => {
  const id = activeTabId.value
  if (!id) return undefined
  return tabs.value.find(t => t.id === id)?.sessionTitle
})

// Highest switch sequence the webview has applied. `tab:switched` carries the
// seq the extension assigned it; a frame with a lower seq is a switch the user
// has already moved past — arriving late across the fork-IPC boundary — and is
// dropped instead of clobbering activeTabId (the overtake bug: "went back to A,
// the iframe finished loading B").
const order = new TabSwitchOrder()
// The window numbers clicks across extension restarts, including those without a preview.
let latestChoice = 0
/** The switch of the host the page has applied last. What the page reports with
 *  it answers this switch and none before it. */
export const appliedSwitch = signal<{ tabId: string | null; seq: number; generation: number; choice?: number } | null>(null)
// A cold chat has a choice number too, even without a tab to paint.
type Picked = { tab: string | null; request?: string; session?: string; choice?: number }
export const pendingPick = signal<Picked | null>(null)

export function switchTabLocal(tab: string | null): void {
  pendingPick.value = tab ? { tab } : null
  activeTabId.value = tab
}

/** An open native chat already has a stable key in both the strip and the page.
 *  Never guess by title or folder, or use a record with two possible owners. */
export function previewChat(key: string | null, session: string | null, choice: number): void {
  if (choice < latestChoice) return
  if (choice === latestChoice && (session || pendingPick.peek()?.choice !== choice)) return
  latestChoice = choice
  if (!session) {
    pendingPick.value = null
    const confirmed = appliedSwitch.peek()?.tabId
    activeTabId.value = confirmed && tabs.peek().some(t => t.id === confirmed) ? confirmed : null
    return
  }
  const matches = key ? tabs.peek().filter(t => t.chatKey === key) : []
  const tab = matches.length === 1 ? matches[0].id : null
  pendingPick.value = { tab, session, choice }
  if (tab) activeTabId.value = tab
}

export function selectChatTab(bridge: Pick<KaminBridgeApi, 'switchTab'>, id: string): void {
  wantedOpening = undefined
  const request = mintTabId()
  const previous = { tab: activeTabId.peek(), pick: pendingPick.peek() }
  pendingPick.value = { tab: id, request }
  activeTabId.value = id
  try {
    bridge.switchTab(id, request)
  } catch (error) {
    // A disconnected transport can reject the send before any reply is possible.
    if (pendingPick.peek()?.request === request) {
      pendingPick.value = previous.pick
      activeTabId.value = previous.tab
    }
    throw error
  }
}

type Receipt = { choice?: number; request?: string }
// The host comes to a new chat before it answers the request for it. The page
// goes along, unless the person has chosen another chat since.
const openingTabs = new Set<string>()
let wantedOpening: string | undefined
export function beginTabOpen() {
  const tabId = mintTabId()
  openingTabs.add(tabId)
  wantedOpening = tabId
  return { tabId, done: () => openingTabs.delete(tabId) }
}
/** Only the answer to this action settles it. Older peers echo only the tab. */
export function applyTabSwitch(tabId: string | null, seq?: number, generation = 0, receipt?: Receipt): boolean {
  if (tabId && tabId !== wantedOpening && openingTabs.has(tabId) && !receipt?.request && !receipt?.choice) return false
  const pick = generation > order.generation ? null : pendingPick.peek()
  if (receipt?.choice) {
    if (receipt.choice < latestChoice) return false
  } else if (pick?.choice) {
    // Older hosts only repeat a sequence. An unnumbered startup read (seq 0)
    // or a switch missing a known host's receipt cannot override a click.
    if ((!seq || appliedSwitch.peek()?.choice) && pick.tab !== tabId) return false
  } else if (pick?.request && receipt?.request) {
    if (receipt.request !== pick.request) return false
  } else if (pick && pick.tab !== tabId) return false
  if (!order.take(seq, generation)) return false
  if (receipt?.choice) latestChoice = receipt.choice
  pendingPick.value = null
  if (typeof seq === 'number') {
    appliedSwitch.value = { tabId, seq, generation, choice: receipt?.choice }
  }
  activeTabId.value = tabId
  return true
}

/** Pinned set — source of truth for `pinned` UI state.
 *  Runtime pin toggles patch both this set and the `tabs` array so listeners
 *  don't need to query two places. */
export const pinnedTabs = signal<Set<string>>(new Set())
/** Per-folder ordering key list. When a folder is not in the map the default
 *  `createdAt` sort kicks in. Order applies within a folder group. */
export const tabOrder = signal<Map<string, string[]>>(new Map())
/** Linear ordering for the top TabsBar strip — ignores folder grouping, one
 *  list for the whole strip. Unknown ids fall to the end. */
export const topTabsOrder = signal<string[]>([])

// Перенос и отрисовка используют один порядок, включая ещё не сохранённые чаты.
export const orderedTopTabs = computed(() => {
  const live = new Map(tabs.value.map(tab => [tab.id, tab]))
  const ordered: TabInfo[] = []
  for (const id of topTabsOrder.value) {
    const tab = live.get(id)
    if (tab) ordered.push(tab)
    live.delete(id)
  }
  return ordered.concat([...live.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
})

/** Pinned sessions that are no longer live (tab was closed / never reopened
 *  after an app restart). Kept around so the top TabsBar can render them as
 *  "sleeping" chips — click revives the session via resume. When a live tab
 *  materialises with a matching conversationId, the ghost is reclaimed and
 *  its pin carries over to the real tab id. */
export const ghostPinnedTabs = signal<PersistedTabState[]>([])
