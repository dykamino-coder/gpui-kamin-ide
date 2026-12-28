// The page's tab list is the host's whole list, not what change events it
// happened to hear. Events fired before the page listened (a start, a reload,
// a reconnect, a hidden view) are gone; so the page takes a snapshot when it
// starts listening and whenever the host names a tab the page does not know.
// The host numbers its list (`revision`): a snapshot or event older than the
// list the page holds is not applied, so a late reply never rolls it back. A
// restarted host numbers from the start under a higher `generation`.
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { mergeReconnectTabSnapshot } from './tab-connection-reconcile'

export interface TabListSnapshot {
  revision?: number
  generation?: number
  tabs: TabInfo[]
}

export interface TabListSyncDeps {
  /** The host's numbered list; a host without it answers with listTabs. */
  snapshot: () => Promise<TabListSnapshot | TabInfo[]>
  current: () => TabInfo[]
  apply: (tabs: TabInfo[]) => void
  warn?: (message: string, error: unknown) => void
}

export class TabListSync {
  private revision = -1
  private generation = 0
  private request = 0
  private pending = false
  private disposed = false

  constructor(private readonly deps: TabListSyncDeps) {}

  /** A change event: true when it is not older than the list the page holds. */
  accept(revision: unknown, generation = 0): boolean {
    if (typeof revision !== 'number') return true
    if (generation < this.generation || (generation === this.generation && revision < this.revision)) return false
    this.generation = generation
    this.revision = revision
    return true
  }

  /** Takes the host's list now. Rows created while it is on its way stay. */
  pull(): void {
    if (this.disposed) return
    const id = ++this.request
    this.pending = true
    const baseline = new Set(this.deps.current().map((tab) => tab.id))
    this.deps.snapshot().then(
      (reply) => {
        if (id !== this.request || this.disposed) return
        this.pending = false
        const snapshot = Array.isArray(reply) ? { tabs: reply } : reply
        if (!snapshot || !Array.isArray(snapshot.tabs) || !this.accept(snapshot.revision, snapshot.generation)) return
        this.deps.apply(mergeReconnectTabSnapshot(this.deps.current(), snapshot.tabs, baseline))
      },
      (error: unknown) => {
        if (id === this.request) this.pending = false
        this.deps.warn?.('[bridge] tab list snapshot failed', error)
      },
    )
  }

  /** The host named this tab: a page that does not know it takes the list. */
  ensure(tabId: string | null | undefined): void {
    if (!tabId || this.pending || this.deps.current().some((tab) => tab.id === tabId)) return
    this.pull()
  }

  dispose(): void {
    this.disposed = true
  }
}
