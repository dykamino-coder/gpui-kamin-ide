// The host keeps each chat's draft, as the browser workspace host does: in KaminIDE a draft
// kept in the chat panel's own document died with it. Same channels, same store (CAS by
// revision, one file per chat) and the same client in the webview.
import { ipcMain } from '@kaminide/host-compat'
import { isActive } from '../../draft-files'
import { WorkspaceDrafts } from '../../draft-state'
import { WorkspaceRefusalRestores } from '../../refusal-restores'
import type { DraftNotice, Returned } from '../../draft-recovery'
import { draftAhead } from './draft-ahead'
import { DraftNotices } from './draft-notices'
import { draftDigest, type SentSource } from './sent-source'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import type { DraftRef } from '../../submission-window'
import type { CheckedDraft, WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

export interface DraftsIpcContext {
  storageDir: () => string
  config: () => { serverUrl?: string; token?: string }
  /** The draft a tab's connection kept for a refused message (taken once). */
  claimRestore?: (tabId: string, id: string) => CheckedDraft | undefined
  /** A refused draft the input could not take: kept by the tab, and its
   *  receipt (kept, with the reason) told to every view. */
  savedRestore?: (tabId: string, id: string) => WorkspaceDraft | null | undefined
  /** The kept ones of a tab the user has not decided about yet. */
  waitingRestores?: (tabId: string) => string[]
  keepRestore?: (tabId: string, id: string, draft: WorkspaceDraft) => void
  keptNotice?: (tabId: string, update: Record<string, unknown>) => void
  /** Every view hears an accepted draft (workspace:draft:state). */
  published: (id: string, state: unknown) => void
  /** Every view hears the tab's draft notice (workspace:draft:notice). */
  notice?: (tabId: string, text: string, recovered?: { folders?: string[] | undefined }) => void
  /** The chats that are open: a draft of any other is gone with its chat. */
  tabIds: () => string[]
  /** The scope drafts are filed under besides server and token. */
  root?: string
}

/** Which chat a tab shows. A tab id lives only as long as the process; the
 *  chat outlives it (KaminIDE gives its tabs new ids at every start), so the
 *  draft is filed under the chat. Without an owner a tab is its own chat. */
export interface DraftChats {
  key(tabId: string): string
  /** The chat a tab showed that is closed, while that chat exists. */
  showed?(tabId: string): string | undefined
  /** Every chat that still exists, open in a tab or not. */
  live(): string[]
}

export interface NativeDrafts {
  busy?(tabId: string): Promise<unknown> | undefined
  prune(): void | Promise<void>
  /** Files drafts by the owner's chats from now on. */
  useChats(chats: DraftChats): void
  /** The tab now belongs to its chat: a draft typed before that moves with it. `beside`:
   *  other chats that name the same conversation. It has one draft, where its tab is. */
  bound(tabId: string, beside?: readonly string[]): void
  /** History reopened a recoverable workspace chat under a new tab id. */
  refile?(from: string, to: string): void | Promise<void>
  /** Every frame the host sends its views: a refused message goes back into its
   *  chat's draft here, with or without a panel open (refusal-restores.ts). */
  observe(frame: HostFrame): void | Promise<void>
  /** The pages hear a chat's draft with its rows, before they show it. */
  ahead(tabId: string): void
  /** The chat a tab shows now (its store key). */
  chat(tabId: string): string
  /** The chat a person typed for in this tab, also when it is closed by now. */
  typedFor(tabId: string): string
  /** The tab that shows the chat now, whose pages hear of its draft; else the chat. */
  shownBy(chat: string): string
  /** Hears every tab that is bound to its chat (other per-chat state follows). */
  onBound(listener: (tabId: string) => void): void
  /** The draft a message is sent from, when the store holds exactly it
   *  (its text and attachments): its revision and digest, else undefined. */
  sentFrom(tabId: string, source: SentSource): DraftRef | undefined
  /** The message sent from sent is accepted: that draft is cleared, unless
   *  it changed since (a newer revision is the user's next text). */
  clearSent(tabId: string, sent: DraftRef): void | Promise<void>
  /** A message was accepted while the store did not hold its text yet: the page's save of
   *  exactly that text, based on the store as it is now, is cleared when it lands. */
  expectSent(tabId: string, source: SentSource): void
  /** The tab's queued messages come back to the input (Escape, a dismissed
   *  queue row, a refusal): the next save is the user's text, never a late
   *  copy of a message on its way, so it is not cleared. */
  forgetSent(tabId: string): void
  /** A message was accepted for sending: what its draft holds now was there
   *  before it, so a refusal of it is not kept from that text. */
  sent(tabId: string, id: string): void
  returned: Returned
  /** The chat left something in its input. */
  holds(tabId: string): boolean
  /** The draft that comes next to this tab is recovered: `notice` stays with it. */
  recovering(tabId: string, notice: DraftNotice): void
  /** `asked`: the person takes them back now, in this chat. */
  returnQueue(tabId: string, items: WorkspaceDraft[], ids: string[], asked?: boolean, failed?: string): boolean | Promise<boolean>
}

/** Drafts are scoped to the profile's server and token, like the browser host's. */
const NATIVE_ROOT = 'kaminide-native'
/** How long a save of an accepted message's text is still taken for the one the page had on its way. */
const IN_FLIGHT_MS = 5000

export function registerDraftsIPC(ctx: DraftsIpcContext): NativeDrafts {
  let current: { key: string; drafts: WorkspaceDrafts } | undefined
  const drafts = (): WorkspaceDrafts => {
    const { serverUrl = '', token = '' } = ctx.config()
    const key = JSON.stringify([serverUrl, token])
    if (current?.key !== key) current = { key, drafts: new WorkspaceDrafts(ctx.storageDir(), ctx.root ?? NATIVE_ROOT, serverUrl, token) }
    return current.drafts
  }
  let chats: DraftChats = { key: (id) => id, live: () => ctx.tabIds() }
  const notices = new DraftNotices(drafts, (id) => chats.key(id), (...args) => ctx.notice?.(...args))
  const published = (id: string, state: unknown) => {
    ctx.published(id, state)
    notices.stored(id)
  }
  const busy = (tab: string) => refusals.busy(tab) ?? current?.drafts.busy(chats.key(tab))
  const ahead = draftAhead(tab => busy(tab) ? undefined : refusals.tell(chats.key(tab), drafts().get(chats.key(tab))),
    (tab, state) => (ctx.published(tab, state), notices.tell(tab)))
  ipcMain.handle('workspace:draft:get', (_event: unknown, id: unknown) => {
    const tab = String(id), store = drafts(), key = chats.key(tab)
    const read = () => {
      if (store !== drafts() || key !== chats.key(tab)) throw new Error('The chat changed while reading its draft')
      notices.tell(tab)
      return refusals.tell(key, store.get(key))
    }
    const wait = busy(tab)
    return wait ? wait.then(read, read) : read()
  })
  // Messages accepted while the page's save of their text was still on its way
  // (a send right after typing): that save, when it lands, is cleared at once.
  const inFlight = new Map<string, { revision: number; digest: string; until: number }>()
  ipcMain.handle('workspace:draft:update', async (_event: unknown, id: unknown, revision: unknown, value: unknown, over?: unknown) => {
    const tabId = String(id)
    const store = drafts(), key = chats.key(tabId)
    // A tab that had no session yet keeps its draft under its own id, and the draft moves with it.
    const currentOwner = () => store === drafts() && (key === tabId || key === chats.key(tabId))
    const write = (beside?: string[]) => store.update(key, revision, value, undefined, { ...(beside && { beside }) })
    let result = over === undefined ? await write()
      : await refusals.save(tabId, { revision, over, text: String((value as { text?: unknown } | null)?.text) }, write)
    if (!currentOwner()) throw new Error('The draft belongs to a different chat now')
    if (result.accepted) published(tabId, result.state)
    const sent = inFlight.get(tabId)
    if (result.accepted || (sent && sent.until <= Date.now())) inFlight.delete(tabId)
    if (result.accepted && sent && sent.until > Date.now() && revision === sent.revision &&
        draftDigest(store.get(key).value) === sent.digest) {
      const cleared = await store.update(key, result.state.revision, { text: '', attachments: [] }, undefined, clearing(key))
      if (!currentOwner()) throw new Error('The draft belongs to a different chat now')
      if (cleared.accepted) {
        ctx.published(tabId, cleared.state)
        result = cleared
      }
    }
    return result.accepted ? result : { accepted: false, state: refusals.tell(key, result.state) }
  })
  // The same store under the tab's chat: what a view sees for this tab.
  const byTab = {
    storeForOwner: drafts,
    get: (key: string) => drafts().get(key),
    update: (...args: Parameters<WorkspaceDrafts['update']>) => drafts().update(...args),
    owner: (tabId: string) => chats.key(tabId),
  }
  const refusals = new WorkspaceRefusalRestores(
    byTab,
    (tabId, id) => ctx.claimRestore?.(tabId, id),
    published,
    (tabId, text) => ctx.notice?.(tabId, text),
    // Only a host that can keep a refusal and tell its views may hold one back
    // from the draft; without both it joins the draft instead of being lost.
    ctx.keepRestore && ctx.keptNotice &&
      { saved: ctx.savedRestore, waiting: ctx.waitingRestores, keep: ctx.keepRestore, notice: ctx.keptNotice },
    // A refused message comes back to the input: its save is the user's text.
    (tabId) => inFlight.delete(tabId),
  )
  ipcMain.handle('submission:resolve-kept', (_event: unknown, tabId: unknown, id: unknown, action: unknown) => {
    if (typeof tabId !== 'string' || !ctx.tabIds().includes(tabId) || typeof id !== 'string' || !id)
      throw new Error('Unknown draft or message')
    return refusals.resolve(tabId, id, action)
  })
  const clearing = (key: string) => ({ saved: (before: number, after: number) => refusals.over.cleared(key, before, after) })
  const boundListeners: Array<(tabId: string) => void> = []
  const guard = (what: string, run: () => void | Promise<void>) => {
    const warn = (error: unknown) => console.warn(`[bridge] Could not ${what}`, error)
    try { return run()?.catch(warn) } catch (error) { warn(error) }
  }
  return {
    busy,
    refile: async (from, to) => {
      const moved = await drafts().move(from, to)
      if (moved) published(to, moved)
    },
    prune: () => guard('drop the drafts of closed chats', () => {
      const open = new Set(ctx.tabIds())
      for (const [id, sent] of inFlight) if (!open.has(id) || sent.until <= Date.now()) inFlight.delete(id)
      return drafts().prune(chats.live())
    }),
    useChats: (next) => void (chats = next),
    bound: (tabId, beside = []) => {
      const moving = guard('file a draft under its chat', async () => {
        const target = chats.key(tabId)
        let moved
        try {
          // All begin now: a page that reads the draft next gets what is on its way.
          moved = (await Promise.all([tabId, ...beside].map(from => drafts().move(from, target)))).filter(Boolean).at(-1)
        } catch (error) {
          ctx.notice?.(tabId, 'Could not transfer the saved draft. Keep this chat open and check storage.')
          throw error
        }
        if (target !== chats.key(tabId)) return
        if (moved) ctx.published(tabId, moved)
        // The pages of this tab may still hold the draft of the chat that had it.
        else if (beside.length && drafts().get(target).revision) ctx.published(tabId, drafts().get(target))
      })
      const notify = () => { for (const listener of boundListeners) guard('bind a chat', () => listener(tabId)) }
      if (moving && busy(tabId)) void moving.then(notify)
      else notify()
    },
    observe: (frame) => (frame.channel === 'tab:switched' && ahead((frame.args as unknown[])[0]), refusals.observe(frame)),
    ahead,
    sent: (tabId, id) => guard('note a sent message', () => refusals.sent(tabId, id)),
    holds: (tabId) => isActive(drafts().get(chats.key(tabId)).value),
    recovering: (tabId, notice) => notices.expect(tabId, notice),
    returned: (tabId) => drafts().returned(chats.key(tabId)),
    returnQueue: (...args) => refusals.returnQueue(...args),
    chat: (tabId) => chats.key(tabId),
    typedFor: (tabId) => chats.showed?.(tabId) ?? chats.key(tabId),
    shownBy: (chat) => ctx.tabIds().find(id => chats.key(id) === chat) ?? chat,
    onBound: (listener) => {
      boundListeners.push(listener)
    },
    sentFrom: (tabId, source) => {
      if (!source.text && !source.attachments.length) return undefined
      let found: DraftRef | undefined
      // A draft store that cannot be read never stops the message itself.
      guard('find the draft of a message', () => {
        const state = byTab.get(chats.key(tabId))
        const digest = draftDigest(source)
        if (state.revision > 0 && draftDigest(state.value) === digest) found = { revision: state.revision, digest }
      })
      return found
    },
    expectSent: (tabId, source) => {
      if (!source.text && !source.attachments.length) return
      guard('note a message sent before its draft was saved', () => {
        inFlight.set(tabId, { revision: byTab.get(chats.key(tabId)).revision, digest: draftDigest(source), until: Date.now() + IN_FLIGHT_MS })
      })
    },
    forgetSent: (tabId) => {
      inFlight.delete(tabId)
    },
    clearSent: (tabId, sent) => {
      return guard('clear the draft of a sent message', async () => {
        const store = drafts(), key = chats.key(tabId), state = store.get(key)
        if (state.revision !== sent.revision || draftDigest(state.value) !== sent.digest) return
        const result = await store.update(key, sent.revision, { text: '', attachments: [] }, undefined, clearing(key))
        if (result.accepted && store === drafts() && key === chats.key(tabId)) ctx.published(tabId, result.state)
      })
    },
  }
}
