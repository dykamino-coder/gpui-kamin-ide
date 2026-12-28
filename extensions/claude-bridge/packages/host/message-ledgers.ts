// What is written and sent in every chat, filed on this host: the drafts, and
// the delivery state of each message. The two settle against each other, since a
// message is a draft that was sent, and one refused becomes a draft again.
import { ipcMain } from '@kaminide/host-compat'
import type { QueueEntry } from '@kamin/bridge-submissions'
import { isAgentEngine } from './shared/types'
import { bridgeStatePath } from './main/bridge-state'
import type { ConfigStore } from './main/config/store'
import { registerDraftsIPC, type NativeDrafts } from './main/ipc/drafts'
import { NativeSubmissions } from './main/native-submissions'
import { chatReaders } from './main/tabs/tab'
import { bindSentDrafts } from './main/sent-draft'
import type { TabManager } from './main/tab-manager'
import { submissionAddress } from './submission-address'
import type { SubmissionStorage } from './submission-state'

/** How much of a chat's mirror a restored receipt is settled against. */
const RESTORE_SETTLE_RECORDS = 200

export function messageLedgers({ config, history, tabs, broadcast, root, submissions: storage }: {
  config: () => ReturnType<ConfigStore['get']>
  history?: () => string[]
  tabs: TabManager
  broadcast: (channel: string, ...args: unknown[]) => void
  root?: string
  submissions?: SubmissionStorage
}): { drafts: NativeDrafts; submissions: NativeSubmissions } {
  const storageDir = () => bridgeStatePath()
  const wake = (id: string) => {
    const tab = tabs.getTab(id)
    if (tab && !tab.waits && tab.connection.getState().status === 'disconnected') tab.connection.connect()
    else tabs.attachDormant(id)
  }
  const notice = (tabId: string, text: string, selection?: object) => broadcast('workspace:draft:notice', tabId, text, selection)
  const drafts = registerDraftsIPC({
    storageDir, config, root,
    published: (id, state) => broadcast('workspace:draft:state', id, state),
    tabIds: () => tabs.listTabs().map(tab => tab.id),
    savedRestore: (tabId, id) => submissions.keptDraft(tabId, id),
    waitingRestores: (tabId) => submissions.keptIds(tabId),
    claimRestore: (tabId, id) => tabs.acts.claimRestores(tabId, [id])[0],
    notice,
    keepRestore: (tabId, id, draft) => tabs.acts.keepRestore(tabId, id, draft),
    keptNotice: (tabId, update) => broadcast('session:submission', tabId, update),
  })
  const submissions: NativeSubmissions = new NativeSubmissions({
    storageDir, config, root, storage, history,
    publish: broadcast,
    entries: (tabId) => tabs.getConnection(tabId)?.getChatEntries() ?? [],
    chat: (tabId) => drafts.chat(tabId), returned: drafts.returned,
    transcriptOnDisk: async (tabId) =>
      ((await tabs.getConnection(tabId)?.readMirrorTail(RESTORE_SETTLE_RECORDS)) ?? []) as QueueEntry[],
    attach: wake,
    delivery: {
      target: id => {
        const tab = tabs.getTab(id)
        if (!tab) return
        const c = tab.connection, engine = c.getEngine(), next = c.goesTo()
        return { chatKey: tab.restoredKey, continuedFrom: tab.predecessor ? [tab.predecessor] : undefined, model: tab.model, effort: tab.effort,
          conversation: tab.conversationId ?? c.getConversationId() ?? '', engine, cwd: tab.config.cwd ?? '',
          ...(next && { leaving: engine, engine: next.engine, model: next.model ?? undefined, effort: undefined }),
          // The engine it leaves is given nothing written for the next one: no answer is owed for it there.
          session: !next && c.canSubmit() && !c.isIdentityHeld() ? c.getSessionId() : undefined }
      },
      wake, notice, draftOwner: drafts.chat,
      send: (tab, text, id, source) => tabs.getConnection(tab)?.submitText(text, id, source, true) ?? false,
      steer: (tab, id) => tabs.acts.submissionAction(tab, id, 'steer'),
      restore: (tab, items, ids) => {
        drafts.forgetSent(tab)
        return drafts.returnQueue(tab, items, ids)
      },
      rescue: ({ cwd, engine, model, effort }) => tabs.createTab({
        ...config(), cwd, ...(isAgentEngine(engine) ? { engine, model, effort } : {}),
      }, { dormant: true, background: true }),
    },
  })
  chatReaders.set(tabs.hooks, id => submissions.record(id))
  tabs.hooks.messageWaits = tab => submissions.delivery?.waits(tab) ?? false
  tabs.hooks.enginePicked = tab => submissions.delivery?.picked(tab)
  tabs.hooks.engineSettled = tab => submissions.delivery?.attached(tab)
  tabs.hooks.closingQueue = (tab, session) => submissions.delivery?.closingQueue(tab, session)
  bindSentDrafts(submissions, drafts, notice)
  ipcMain.handle('workspace:queue-dismiss', (_event: unknown, tabId: unknown, ids: unknown) => {
    if (typeof tabId !== 'string' || !tabs.getConnection(tabId)) throw new Error('Unknown queue session')
    submissions.dismissQueue(tabId, ids)
    drafts.forgetSent(tabId)
  })
  // A page holds only a preview of a long message: the whole when the user
  // edits it or takes it back.
  ipcMain.handle('submission:draft', (_event: unknown, tabId: unknown, id: unknown, mode?: unknown, route?: unknown) => {
    if (typeof tabId !== 'string' || typeof id !== 'string') return null
    if (mode === 'admission') {
      const address = route ? submissionAddress({ conversation: '', engine: '', cwd: '' }, route) : undefined
      return submissions.admission(tabId, id, address)
    }
    return submissions.submissionDraft(tabId, id) ?? null
  })
  return { drafts, submissions }
}
