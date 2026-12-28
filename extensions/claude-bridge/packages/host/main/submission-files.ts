// Browser tabs survive a restart. Native tabs get new ids, so their
// receipts are filed by chat and restored when a tab binds to that chat.
import { keepUnreadable } from './durable-file'
import { workspaceScope } from '../workspace-credentials'
import { boundClaims } from '@kamin/bridge-client/transcript'
import type { DeliveryPort } from '../host-delivery'
import {
  deliveryKey, WorkspaceSubmissionState,
  type Settled, type SubmissionState,
  type SubmissionStorage,
} from '../submission-state'
import type { QueueEntry } from '@kamin/bridge-submissions'

/** Same scope as the drafts: the profile's server and token. */
const NATIVE_ROOT = 'kaminide-native'

export interface NativeSubmissionsContext {
  delivery?: DeliveryPort
  history?(): string[]
  storageDir: () => string
  config: () => { serverUrl?: string; token?: string }
  /** Every view hears a receipt (session:submission) and a resolved question. */
  publish: (channel: string, ...args: unknown[]) => void
  /** The tab's transcript rows the receipts are settled against. */
  entries: (tabId: string) => readonly QueueEntry[]
  returned?: import('../draft-recovery').Returned
  chat: (tabId: string) => string
  /** The scope the state is filed under besides server and token. */
  root?: string
  /** Storage the embedder keeps by tab and restores at once (`restore`): the
   *  browser host, whose tab ids outlive a restart. Without it the state is
   *  filed by chat and a chat's comes back when a tab is bound to it. */
  storage?: SubmissionStorage
  /** Settle restored receipts against the local mirror before showing them. */
  transcriptOnDisk?: (tabId: string) => Promise<readonly QueueEntry[]>
  /** Attaches a dormant tab to its conversation, as the user's first act in
   *  it does: restored unconfirmed messages are settled by the server's list. */
  attach?: (tabId: string) => void
}

// An embedder supplies one fixed, already scoped store for its lifetime.
export function scopeOf(ctx: NativeSubmissionsContext) {
  if (ctx.storage) return 'workspace'
  const { serverUrl = '', token = '' } = ctx.config()
  return workspaceScope(ctx.root ?? NATIVE_ROOT, serverUrl, token)
}

const empty = (): SubmissionState => ({ submissions: [], consumedRows: [] })

/** The stored state, by chat. Chats no tab shows yet stay as they were. */
export class ChatFiledStorage implements SubmissionStorage {
  private dormant: SubmissionState | undefined
  private readonly store: WorkspaceSubmissionState
  restoring: Map<string, string> | undefined

  constructor(private readonly ctx: NativeSubmissionsContext, primary: { scope?: string }) {
    const { serverUrl = '', token = '' } = ctx.config()
    this.store = new WorkspaceSubmissionState(ctx.storageDir(), ctx.root ?? NATIVE_ROOT, serverUrl, token, primary)
  }

  blocked = false

  private stored(): SubmissionState {
    if (!this.dormant) {
      this.dormant = this.store.load(keepUnreadable)
      // Older attempts were filed by the tab's chat key.
      for (const item of this.dormant.submissions) {
        if (item.delivery?.chatKey || item.delivery?.conversation)
          item.tabId = deliveryKey(item.delivery)
      }
    }
    return this.dormant
  }

  catalog() {
    if (!this.readable()) return
    const state = this.stored()
    const rows = state.chats
    delete state.chats
    return rows
  }

  references() {
    const dormant = this.stored()
    return [...dormant.submissions.map(s => s.tabId), ...(dormant.settled ?? []).map(s => s[0])]
  }

  readable(): boolean {
    try { this.stored(); this.blocked = false }
    catch { this.blocked = true }
    return !this.blocked
  }

  /** The records of the chats being restored, under their tab ids; they leave
   *  the dormant set (the presentation holds them from now on). */
  load(): SubmissionState {
    const dormant = this.stored()
    const tabOf = this.restoring
    if (!tabOf?.size) return empty()
    const mine = (chat: string) => tabOf.has(chat)
    const barrier = (key: string) => mine(key) || key.startsWith('conversation-')
    const out: SubmissionState = {
      submissions: dormant.submissions
        .filter((item) => mine(item.tabId))
        .map((item) => ({ ...item, tabId: tabOf.get(item.tabId)! })),
      consumedRows: dormant.consumedRows.filter(([chat]) => mine(chat)).map(([chat, rows]) => [tabOf.get(chat)!, rows]),
      settled: (dormant.settled ?? [])
        .filter(([chat]) => barrier(chat))
        .map(([chat, ...entry]): Settled => [chat.startsWith('conversation-') ? chat : tabOf.get(chat)!, ...entry]),
    }
    this.dormant = {
      chats: dormant.chats,
      submissions: dormant.submissions.filter((item) => !mine(item.tabId)),
      consumedRows: dormant.consumedRows.filter(([chat]) => !mine(chat)),
      settled: (dormant.settled ?? []).filter(([chat]) => !barrier(chat)),
    }
    return out
  }

  save(state: SubmissionState): Promise<void> {
    if (this.blocked) throw new Error('Waiting to read the submission journal')
    const dormant = this.stored()
    // Session keys are hashed. Resolve once per tab, only for this write.
    const keys = new Map<string, string>()
    const chat = (tabId: string) => {
      if (tabId.startsWith('conversation-')) return tabId
      if (!keys.has(tabId)) keys.set(tabId, this.ctx.chat(tabId))
      return keys.get(tabId)!
    }
    const submissions = state.submissions.map(item => ({ ...item, tabId: item.delivery?.chatKey ?? chat(item.tabId) }))
    const consumedRows = state.consumedRows.map(([tabId, rows]): [string, string[]] => [chat(tabId), rows])
    const settled = (state.settled ?? []).map(([tabId, ...entry]): Settled => [chat(tabId), ...entry])
    // Only load() can transfer dormant identities to the active ledger.
    const held = new Set(keys.values())
    return this.store.save({
      chats: [...(dormant.chats ?? []), ...(state.chats ?? [])],
      submissions: [...submissions, ...dormant.submissions],
      consumedRows: boundClaims([...dormant.consumedRows.filter(([key]) => !held.has(key)), ...consumedRows]),
      settled: [...settled, ...(dormant.settled ?? [])],
    })
  }
}
