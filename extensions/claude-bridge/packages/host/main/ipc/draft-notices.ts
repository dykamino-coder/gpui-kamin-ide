// What the person is told beside a recovered draft. The host keeps it with the
// draft and says it to every page that opens it, until the draft is sent or the
// notice is dismissed: a restart does not lose it.
import { ipcMain } from '@kaminide/host-compat'
import type { DraftNotice } from '../../draft-recovery'
import type { WorkspaceDrafts } from '../../draft-state'

export class DraftNotices {
  /** Tabs whose recovered draft no page was told of yet. */
  private readonly untold = new Set<string>()

  constructor(private readonly store: () => WorkspaceDrafts, private readonly key: (tabId: string) => string,
    private readonly say: (tabId: string, text: string, recovered?: { folders?: string[] | undefined }) => void) {
    ipcMain.handle('workspace:draft:dismiss', async (_event: unknown, id: unknown) => {
      await store().dismiss(key(String(id)))
      say(String(id), '')
    })
  }

  expect(tabId: string, notice: DraftNotice): void {
    this.store().expect(this.key(tabId), notice)
    this.untold.add(tabId)
  }

  /** The tab's draft was stored. */
  stored(tabId: string): void {
    if (this.untold.delete(tabId)) this.tell(tabId)
  }

  tell(tabId: string): void {
    const notice = this.store().notice(this.key(tabId))
    if (notice) this.say(tabId, notice.text, { folders: notice.folders })
  }
}
