// A chat outlives its folder: it opens, connects and answers, while its commands
// and every path without a beginning are refused (main/utils/working-directory.ts).
// So each chat says whether its folder is there.
import type { TabManager } from './main/tab-manager'
import type { Tab } from './main/tabs/tab'
import { folderState } from './recovery-place'

/** How soon a shown chat hears that its folder is back. */
const AGAIN_MS = 3_000

type Chats = Pick<TabManager, 'getTab' | 'getActiveTabId' | 'notifyTabListChanged'> & { acts: Pick<TabManager['acts'], 'isBeside'> }

export class ChatFolders {
  private readonly looking = new Set<string>()
  private readonly lost = new Set<string>()
  private timer: ReturnType<typeof setInterval> | undefined

  /** @param back starts what could not start while the folder was not there. */
  constructor(private readonly tabs: Chats, private readonly back: (tab: Tab) => void) {}

  /** What the pages are told: a chat opens, comes to the front, runs a turn or
   *  is written in. A folder that went away is noticed before the next message. */
  observe(channel: string, [first]: readonly unknown[]): void {
    if (channel === 'tab:created') void this.look((first as { id: string }).id)
    else if (['tab:switched', 'session:activity', 'workspace:draft:state'].includes(channel) && typeof first === 'string') void this.look(first)
  }

  private async look(id: string): Promise<void> {
    const tab = this.tabs.getTab(id), folder = tab?.config.cwd
    if (!tab || !folder || this.looking.has(id)) return
    this.looking.add(id)
    const state = await folderState(folder)
    this.looking.delete(id)
    if (this.tabs.getTab(id) !== tab || tab.config.cwd !== folder) return
    if (state === 'there') this.lost.delete(id)
    else this.lost.add(id)
    this.follow()
    const now = state === 'there' ? undefined : state
    if (tab.folderLost === now) return
    tab.folderLost = now
    this.tabs.notifyTabListChanged()
    if (!now) this.back(tab)
  }

  private follow(): void {
    if (!this.lost.size) return this.dispose()
    if (this.timer) return
    this.timer = setInterval(() => {
      for (const id of this.lost) {
        if (!this.tabs.getTab(id)) this.lost.delete(id)
        else if (id === this.tabs.getActiveTabId() || this.tabs.acts.isBeside(id)) void this.look(id)
      }
      if (!this.lost.size) this.dispose()
    }, AGAIN_MS)
    this.timer.unref?.()
  }

  dispose(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }
}
