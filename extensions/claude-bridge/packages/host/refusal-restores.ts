// The host owns each tab's draft, so it is the one that puts a refused
// message back into it. No page has to be open or to survive until the refusal
// arrives: every page sees the result as an ordinary draft change. How the
// message meets the draft and that it does so once per draft owner is the
// library rule (submission-lifecycle): this class reads and writes the store.
import { NEWER_INPUT, ReturnOnce, returnInto, withoutBridgeContext, type ReturnedBlock } from '@kamin/bridge-submissions'
import { draftOf, formatBytes, MAX_DRAFT_BYTES, unrestoredNotice, type CheckedDraft, type WorkspaceDraft, type WorkspaceDraftWireReply, type WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'
import type { WorkspaceDrafts } from './draft-state.js'
import { keptMessage, notWritten, sameDraft } from './kept-message.js'
import { ReturnedOverDrafts, saveBeside, type PutBack } from './returned-over.js'
import type { DraftReturn } from './draft-recovery.js'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

type DraftFiles = Pick<WorkspaceDrafts, 'get' | 'update'> & Partial<Pick<WorkspaceDrafts, 'busy'>>

export class WorkspaceRefusalRestores {
  private readonly once = new ReturnOnce()
  /** Open tabs seen here, each under the owner of its draft. */
  private readonly tabs = new Map<string, string>()
  private readonly blocks = new Map<string, ReturnedBlock>()
  readonly over = new ReturnedOverDrafts()
  /** The draft revision of its owner when each message was sent (bounded). */
  private readonly sentAt = new Map<string, number>()

  /** `claim` takes the draft the tab's connection kept for this refusal. */
  constructor(
    /** A tab's draft (the KaminIDE host files it under the tab's chat).
     *  `owner` names whose draft that is: tabs of one chat share one. */
    private readonly drafts: DraftFiles & { owner?: (tabId: string) => string; storeForOwner?: () => DraftFiles },
    private readonly claim: (tabId: string, id: string) => CheckedDraft | undefined,
    /** Tells every page the tab's new draft state. */
    private readonly announce: (tabId: string, state: WorkspaceDraftWireState) => void,
    /** Tells every page the tab's draft notice: what could not be returned. */
    private readonly notice: (tabId: string, text: string) => void = () => {},
    /** A refusal the draft could not take: kept whole by the tab's connection
     *  (claimed back through submission:claim-restores) and told to every view. */
    private readonly kept?: {
      saved?: (tabId: string, id: string) => WorkspaceDraft | null | undefined
      /** The kept messages of a tab that still wait for the user. */
      waiting?: ((tabId: string) => string[]) | undefined
      keep: (tabId: string, id: string, draft: WorkspaceDraft) => void
      notice: (tabId: string, update: Record<string, unknown>) => void
    },
    /** A refused message of the tab is on its way back to the input. */
    private readonly returning: (tabId: string) => void = () => {},
  ) {}

  private owner(tabId: string): string {
    const owner = this.drafts.owner?.(tabId) ?? tabId
    this.tabs.set(tabId, owner)
    return owner
  }

  /** A message of the tab was accepted for sending: its draft's revision now
   *  tells later whether anything in the draft was written after the send. */
  sent(tabId: string, id: string): void {
    const owner = this.owner(tabId), key = JSON.stringify([owner, id])
    this.sentAt.delete(key)
    this.sentAt.set(key, this.drafts.get(owner).revision)
    if (this.sentAt.size > 4096) this.sentAt.delete(this.sentAt.keys().next().value!)
  }

  /** Writes a returned message into the tab's draft. `asked`: the user took
   *  it back. Else it goes in only where it meets no newer input. */
  private async put(tabId: string, owner: string, value: WorkspaceDraft, batch: DraftReturn, asked: boolean, sentAt?: number,
    items: readonly PutBack[] = [{ id: batch.ids[0]!, value, asked }], tries = 4): Promise<'put' | 'keep' | 'conflict'> {
    // Bind both the storage scope and file key before the first wait. A tab
    // can change conversations while the previous draft is being cleared.
    const files = this.drafts.storeForOwner?.()
    const store = files ?? this.drafts
    const current = () => this.owner(tabId) === owner && files === this.drafts.storeForOwner?.()
    await store.busy?.(owner)?.catch(() => {})
    if (!files && !current()) return 'conflict'
    const state = store.get(owner)
    const next = returnInto(state.value, value, this.blocks.get(owner), asked, state.revision === sentAt)
    if (next.verdict === 'held') return 'put'
    if (next.verdict === 'keep') return 'keep'
    // The existing manifest covers unchanged files. Avoid serializing their
    // previews again on disk and on every connected page.
    const reuse = state.value.attachments.length > 0 && next.draft.attachments === state.value.attachments
    const update = reuse ? { text: next.draft.text } : next.draft
    // A page may hold newer text the store has not seen: told what came back, it takes no other page for the writer.
    const result = await store.update(owner, state.revision, update, batch,
      { saved: (before, after) => this.over.put(owner, before, after, items) })
    // Text typed meanwhile was saved first: the message meets it.
    if (!result.accepted) return tries && current() ? this.put(tabId, owner, value, batch, asked, sentAt, items, tries - 1) : 'conflict'
    this.blocks.set(owner, next.block)
    // The write succeeded even if a view disconnected during notification.
    if (!current()) return 'put'
    try { this.announce(tabId, this.tell(owner, result.state)) } catch (error) {
      console.warn('[bridge] Could not announce restored draft', error)
    }
    return 'put'
  }

  /** The state of a draft for a page, with what came back into it. */
  tell<T extends { revision: number }>(owner: string, state: T) { return this.over.tell(owner, state, !!this.kept) }

  /** A page saves what was typed over revision `over`: a refusal that came back since waits
   *  beside the draft, as it would had that text been saved in time. */
  async save(tabId: string, typed: { revision: unknown; over: unknown; text: string }, write: (beside?: string[]) => Promise<WorkspaceDraftWireReply>): Promise<WorkspaceDraftWireReply> {
    const kept = this.kept, returned = this.over.beside(this.owner(tabId), typed.revision, typed.over)
    if (!kept || !returned) return write()
    return saveBeside(returned.filter(({ value }) => value.text !== typed.text || value.attachments.length), write, ({ id, value, warning, told }) => {
      kept.keep(tabId, id, value)
      kept.notice(tabId, { ...keptMessage(id, value, warning), restore: value })
      if (told) this.notice(tabId, '')
    }, ({ id }) => this.resolveOnce(tabId, id, 'discard'))
  }

  /** One draft write for the entire fallback queue, before dismissing any row. `asked`: by the person, now. */
  async returnQueue(tabId: string, items: WorkspaceDraft[], ids: string[], asked = true, failed = 'Could not restore queued messages. They remain in the queue. Check the draft and try Escape again.'): Promise<boolean> {
    const owner = this.owner(tabId)
    try {
      const text = items.map(item => item.text).filter(Boolean).join('\n')
      const attachments = items.flatMap(item => item.attachments)
      if (await this.put(tabId, owner, { text, attachments }, { kind: 'queue', ids }, true, undefined,
        items.map((value, i) => ({ id: ids[i]!, value, asked }))) === 'put') return true
    } catch (error) {
      console.warn('[bridge] Could not restore queued messages', error)
    }
    if (owner === this.owner(tabId)) this.notice(tabId, failed)
    return false
  }

  /** Claim before awaiting the write. Resolve only once it commits. A view can
   * disconnect before the reply without losing the draft or applying it twice. */
  resolve(tabId: string, id: string, action: unknown) {
    const owner = this.owner(tabId)
    const run = () => owner === this.owner(tabId) ? this.resolveOnce(tabId, id, action) : 'missing' as const
    const prior = this.restoring.get(owner)
    const job = prior ? prior.then(run, run) : this.resolveOnce(tabId, id, action)
    this.track(owner, job.then(() => {}, () => {}))
    return job
  }

  private async resolveOnce(tabId: string, id: string, action: unknown): Promise<'done' | 'missing'> {
    if (action !== 'restore' && action !== 'discard') throw new Error('Unknown refusal action')
    if (!this.kept) throw new Error('Refusal storage unavailable')
    const owner = this.owner(tabId)
    const saved = this.kept.saved?.(tabId, id)
    if (saved === null) return 'missing'
    const checked = this.claim(tabId, id)?.draft ?? saved
    if (!checked) return 'missing'
    if (action === 'restore') {
      try {
        const { text, attachments } = checked
        if (await this.put(tabId, owner, { text: withoutBridgeContext(text), attachments }, { kind: 'refusal', ids: [id] }, true) !== 'put')
          throw new Error('The draft changed while restoring the message')
      } catch (error) {
        if (this.owner(tabId) === owner) this.kept.keep(tabId, id, checked)
        throw error
      }
    }
    if (owner === this.owner(tabId)) this.kept.notice(tabId, { id, state: 'cancelled', rejected: true, kept: null })
    return 'done'
  }

  private readonly restoring = new Map<string, Promise<void>>()
  busy(tabId: string) { return this.restoring.get(this.owner(tabId)) }

  /** Earlier cards of the same message. It was refused again and is in one
   *  place, the input or one card with the latest reason: these are over. */
  private earlier(tabId: string, id: string, value: WorkspaceDraft): string[] {
    return (this.kept?.waiting?.(tabId) ?? []).filter(other => {
      const draft = other === id ? undefined : this.kept!.saved?.(tabId, other)
      return !!draft && sameDraft({ ...draft, text: withoutBridgeContext(draft.text) }, value)
    })
  }

  observe(frame: HostFrame): Promise<void> | void {
    if (frame.kind !== 'event' || !Array.isArray(frame.args)) return
    if (frame.channel === 'tab:closed') {
      const tabId = frame.args[0]
      if (typeof tabId !== 'string') return
      const owner = this.tabs.get(tabId) ?? tabId
      this.tabs.delete(tabId)
      // Another tab may still show the same draft: its returns stay applied.
      if ([...this.tabs.values()].includes(owner)) return
      this.blocks.delete(owner)
      this.over.forget(owner)
      // Clients may reuse both identifiers for another chat after closing this tab.
      this.once.forget(owner)
      for (const key of this.sentAt.keys()) if (JSON.parse(key)[0] === owner) this.sentAt.delete(key)
      return
    }
    if (frame.channel !== 'session:submission') return
    const [tabId, update] = frame.args as [unknown, Record<string, unknown> | undefined]
    if (typeof tabId !== 'string' || !update || typeof update.id !== 'string' || !update.id) return
    if (!update.rejected || update.snapshot || update.actionRejected || update.kept !== undefined) return
    const owner = this.owner(tabId)
    const prior = this.restoring.get(owner)
    if (this.kept?.saved?.(tabId, update.id) !== undefined || !this.once.take(owner, update.id)) return prior
    const restore = () => this.restore(tabId, owner, update as Record<string, unknown> & { id: string })
    const current = prior ? prior.then(restore, restore) : restore()
    return this.track(owner, current)
  }

  private track(owner: string, current: Promise<void>) {
    this.restoring.set(owner, current)
    const clear = () => { if (this.restoring.get(owner) === current) this.restoring.delete(owner) }
    void current.then(clear, clear)
    return current
  }

  private async restore(tabId: string, owner: string, update: Record<string, unknown> & { id: string }) {
    const sentKey = JSON.stringify([owner, update.id])
    const sentAt = this.sentAt.get(sentKey)
    this.sentAt.delete(sentKey)
    if (owner !== this.owner(tabId)) return
    this.returning(tabId)
    const checked = this.claim(tabId, update.id) ?? draftOf(update.restore) ??
      { draft: { text: typeof update.text === 'string' ? update.text : '', attachments: [] }, unrestored: [] }
    // Why it came back, said in the tab's input: the chat only drops the row,
    // so a message put back into a tab not in view looked lost (F9).
    const told = [typeof update.warning === 'string' ? update.warning : '',
      checked.unrestored.length ? unrestoredNotice(checked.unrestored) : ''].filter(Boolean).join(' ')
    if (checked.unrestored.length) this.notice(tabId, told)
    const value = { text: withoutBridgeContext(checked.draft.text), attachments: checked.draft.attachments }
    if (!value.text && !value.attachments.length) return
    const earlier = this.earlier(tabId, update.id, value)
    // Marked with the text they are the same as: a restart does not offer them either.
    const batch: DraftReturn = { kind: 'refusal', ids: [update.id, ...earlier] }
    let reason: string
    let size = ''
    try {
      const asked = update.takenBack === true, put = await this.put(tabId, owner, value, batch, asked, sentAt,
        [{ id: update.id, value, asked, warning: update.warning, told: !!told && !checked.unrestored.length }])
      // No store to keep it in: it joins the draft rather than being dropped.
      if (put === 'put' || (put === 'keep' && !this.kept && await this.put(tabId, owner, value, batch, true) === 'put')) {
        if (owner !== this.owner(tabId)) return
        if (told && !checked.unrestored.length) this.notice(tabId, told)
        for (const id of earlier) await this.resolveOnce(tabId, id, 'discard')
        return
      }
      reason = put === 'keep' ? NEWER_INPUT : 'the input changed meanwhile'
    } catch (error) {
      reason = notWritten(error)
      const bytes = Buffer.byteLength(value.text)
      if (bytes + Buffer.byteLength(this.drafts.get(owner).value.text) > MAX_DRAFT_BYTES) size = `The message is ${formatBytes(bytes)}.`
    }
    // The input keeps what it holds (the user wrote on after sending, or
    // together they exceed what a draft holds). The refused message is not
    // dropped: the host keeps it whole and the views offer it back.
    if (owner !== this.owner(tabId)) return
    this.kept?.keep(tabId, update.id, checked.draft)
    for (const id of earlier) await this.resolveOnce(tabId, id, 'discard')
    this.kept?.notice(tabId, keptMessage(update.id, value, update.warning, reason, size))
  }
}
