// What is written and sent in every chat, filed on this host: the drafts, and
// the delivery state of each message. The two settle against each other, since a
// message is a draft that was sent, and one refused becomes a draft again.
import * as vscode from 'vscode'
import { ipcMain } from '@kaminide/host-compat'
import type { QueueEntry } from '@kamin/bridge-submissions'
import { CHAT_CLOSED, CHAT_NOT_OPENED } from './delivery-returns'
import { recoveryPlace } from './recovery-place'
import { isAgentEngine, type ConnectionConfig } from './shared/types'
import { bridgeStatePath } from './main/bridge-state'
import type { ConfigStore } from './main/config/store'
import { registerDraftsIPC, type NativeDrafts } from './main/ipc/drafts'
import { NativeSubmissions } from './main/native-submissions'
import { chatReaders } from './main/tabs/tab'
import { bindSentDrafts, nativeAdmission } from './main/sent-draft'
import type { TabManager } from './main/tab-manager'
import { submissionAddress } from './submission-address'
import type { SubmissionStorage } from './submission-state'

/** Opens a chat of its own for the draft of a closed one, in the background. The
 *  draft comes next; what the person has to know of it stays with it. */
export type RecoverChat = (config: ConnectionConfig, closed: string, id?: string) => Promise<string>

type ChatChoice = { cwd?: string; engine?: string; model?: string; effort?: string }
/** A chat that cannot be opened again: what its input holds goes to a chat of its
 *  own with the same choice. Undefined when it holds nothing. */
export type RecoverDraft = (chat: string, choice: ChatChoice) => Promise<string | undefined>

export function messageLedgers({ config, history, tabs, broadcast, root, submissions: storage }: {
  config: () => ReturnType<ConfigStore['get']>
  history?: () => string[]
  tabs: TabManager
  broadcast: (channel: string, ...args: unknown[]) => void
  root?: string
  submissions?: SubmissionStorage
}): { drafts: NativeDrafts; submissions: NativeSubmissions; recover: RecoverChat; recoverDraft: RecoverDraft } {
  const storageDir = () => bridgeStatePath()
  const wake = (id: string) => {
    const tab = tabs.getTab(id)
    if (tab && !tab.waits && tab.connection.getState().status === 'disconnected') tab.connection.connect()
    else tabs.attachDormant(id)
  }
  // A recovered draft names its chat's choice too: the page says when that model is not there.
  const notice = (tabId: string, text: string, recovered?: { folders?: string[] | undefined }) => {
    const { engine, model } = recovered && tabs.listTabs().find(tab => tab.id === tabId) || {}
    broadcast('workspace:draft:notice', tabId, text, engine && { engine, model: model ?? '' }, ...(recovered?.folders ? [recovered.folders] : []))
  }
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
  const recover: RecoverChat = async (config, closed, id) => {
    const place = await recoveryPlace(config.cwd ?? '', vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '', closed)
    const tab = tabs.createTab({ ...config, cwd: place.cwd }, { ...(id && { id }), dormant: true, background: true })
    drafts.recovering(tab, place.notice)
    return tab
  }
  const chosen = ({ cwd, engine, model, effort }: ChatChoice): ConnectionConfig =>
    ({ ...config(), cwd, ...(isAgentEngine(engine) ? { engine, model, effort } : {}) })
  const recoverDraft: RecoverDraft = async (chat, choice) => {
    if (!drafts.holds(chat)) return
    const tab = await recover(chosen(choice), CHAT_NOT_OPENED)
    try { await drafts.refile?.(chat, tab) } catch (error) { tabs.closeTab(tab); throw error }
    return tab
  }
  const submissions: NativeSubmissions = new NativeSubmissions({
    storageDir, config, root, storage, history,
    publish: broadcast,
    entries: (tabId) => tabs.getConnection(tabId)?.getChatEntries() ?? [],
    rowsComing: (tabId) => tabs.getConnection(tabId)?.rowsComing() ?? false,
    chat: (tabId) => drafts.chat(tabId), returned: drafts.returned,
    transcriptOnDisk: async (tabId, since) =>
      ((await tabs.getConnection(tabId)?.readMessagesSince(since)) ?? []) as QueueEntry[],
    attach: wake,
    delivery: {
      target: id => {
        const tab = tabs.getTab(id)
        if (!tab) return
        const c = tab.connection, engine = c.getEngine(), next = c.goesTo()
        const receiptSession = !next && !c.isIdentityHeld() ? c.receiptSession() : undefined
        return { chatKey: tab.restoredKey, continuedFrom: tab.predecessor ? [tab.predecessor] : undefined, model: tab.model, effort: tab.effort,
          conversation: tab.conversationId ?? c.getConversationId() ?? '', engine, cwd: tab.config.cwd ?? '',
          ...(next && { leaving: engine, engine: next.engine, model: next.model ?? undefined, effort: undefined }),
          // The engine it leaves is given nothing written for the next one: no answer is owed for it there.
          receiptSession, session: c.canSubmit() ? receiptSession : undefined }
      },
      wake, notice, draftOwner: drafts.chat,
      send: (tab, text, id, source) => tabs.getConnection(tab)?.submitText(text, id, source, true) ?? false,
      steer: (tab, id) => tabs.acts.submissionAction(tab, id, 'steer'),
      restore: (tab, ...returned) => {
        drafts.forgetSent(tab)
        return drafts.returnQueue(tab, ...returned)
      },
      rescue: choice => recover(chosen(choice), CHAT_CLOSED),
    },
  })
  chatReaders.set(tabs.hooks, id => submissions.record(id))
  tabs.hooks.messageWaits = tab => submissions.delivery?.waits(tab) ?? false
  tabs.hooks.withheldRows = (tab, rows) => submissions.withheldRows(tab, rows as readonly QueueEntry[])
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
  ipcMain.handle('submission:draft', (_event: unknown, tabId: unknown, id: unknown, mode?: unknown, route?: unknown, origin?: unknown) => {
    if (typeof tabId !== 'string' || typeof id !== 'string') return null
    if (mode === 'native-admission')
      return nativeAdmission(submissions, tab => tabs.getConnection(tab)?.getState().authority, tabId, id, route, origin)
    if (mode === 'admission') {
      const address = route ? submissionAddress({ conversation: '', engine: '', cwd: '' }, route) : undefined
      return submissions.admission(tabId, id, address)
    }
    return submissions.submissionDraft(tabId, id) ?? null
  })
  return { drafts, submissions, recover, recoverDraft }
}
