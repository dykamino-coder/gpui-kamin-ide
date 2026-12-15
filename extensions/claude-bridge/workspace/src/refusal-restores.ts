// The host owns each tab's draft, so it is the one that puts a refused
// message back into it. No page has to be open or to survive until the refusal
// arrives: every page sees the result as an ordinary draft change.
import { withReturned, type ReturnedBlock } from '../../webview/shared/draft-return.js'
import { withoutBridgeContext } from '../../server/packages/submission-contract/index.js'
import { draftOf, formatBytes, unrestoredNotice, type CheckedDraft, type WorkspaceDraft, type WorkspaceDraftWireState } from '../../webview/shared/workspace-draft.js'
import type { WorkspaceDrafts } from './draft-state.js'
import type { DraftReturn } from './draft-recovery.js'
import type { HostFrame } from './protocol.js'

/** Refusal ids already put back for open tabs (a repeated frame changes nothing). */
const MAX_APPLIED = 4096

export class WorkspaceRefusalRestores {
  private readonly applied = new Map<string, string>()
  private readonly blocks = new Map<string, ReturnedBlock>()

  /** `claim` takes the draft the tab's connection kept for this refusal. */
  constructor(
    /** A tab's draft (the KaminIDE host files it under the tab's chat). */
    private readonly drafts: Pick<WorkspaceDrafts, 'get' | 'update'>,
    private readonly claim: (tabId: string, id: string) => CheckedDraft | undefined,
    /** Tells every page the tab's new draft state. */
    private readonly announce: (tabId: string, state: WorkspaceDraftWireState) => void,
    /** Tells every page the tab's draft notice: what could not be returned. */
    private readonly notice: (tabId: string, text: string) => void = () => {},
    /** A refusal the draft could not take: kept whole by the tab's connection
     *  (claimed back through submission:claim-restores) and told to every view. */
    private readonly kept?: {
      saved?: (tabId: string, id: string) => WorkspaceDraft | null | undefined
      keep: (tabId: string, id: string, draft: WorkspaceDraft) => void
      notice: (tabId: string, update: Record<string, unknown>) => void
    },
    /** A refused message of the tab is on its way back to the input. */
    private readonly returning: (tabId: string) => void = () => {},
  ) {}

  private prepend(tabId: string, value: WorkspaceDraft, batch: DraftReturn): boolean {
    const state = this.drafts.get(tabId)
    const next = withReturned(state.value, value, this.blocks.get(tabId))
    // The existing manifest covers unchanged files. Avoid serializing their
    // previews again on disk and on every connected page.
    // An explicit empty list also lets a freshly attached view initialize without a read.
    const reuse = state.value.attachments.length > 0 && next.draft.attachments === state.value.attachments
    const update = reuse ? { text: next.draft.text } : next.draft
    const result = this.drafts.update(tabId, state.revision, update, batch)
    if (!result.accepted) return false
    this.blocks.set(tabId, next.block)
    // The write succeeded even if a view disconnected during notification.
    try { this.announce(tabId, result.state) } catch (error) {
      console.warn('[bridge] Could not announce restored draft', error)
    }
    return true
  }

  /** One draft write for the entire fallback queue, before dismissing any row. */
  returnQueue(tabId: string, items: WorkspaceDraft[], ids: string[]): boolean {
    try {
      const text = items.map(item => item.text).filter(Boolean).join('\n')
      const attachments = items.flatMap(item => item.attachments)
      if (this.prepend(tabId, { text, attachments }, { kind: 'queue', ids })) return true
    } catch (error) {
      console.warn('[bridge] Could not restore queued messages', error)
    }
    this.notice(tabId, 'Could not restore queued messages. They remain in the queue. Check the draft and try Escape again.')
    return false
  }

  /** Claim, save and resolve in one synchronous host operation. A view can
   * disconnect before the reply without losing the draft or applying it twice. */
  resolve(tabId: string, id: string, action: unknown): 'done' | 'missing' {
    if (action !== 'restore' && action !== 'discard') throw new Error('Unknown refusal action')
    if (!this.kept) throw new Error('Refusal storage unavailable')
    const saved = this.kept.saved?.(tabId, id)
    if (saved === null) return 'missing'
    const checked = this.claim(tabId, id)?.draft ?? saved
    if (!checked) return 'missing'
    if (action === 'restore') {
      try {
        const { text, attachments } = checked
        if (!this.prepend(tabId, { text: withoutBridgeContext(text), attachments }, { kind: 'refusal', ids: [id] }))
          throw new Error('The draft changed while restoring the message')
      } catch (error) {
        this.kept.keep(tabId, id, checked)
        throw error
      }
    }
    this.kept.notice(tabId, { id, state: 'cancelled', rejected: true, kept: null })
    return 'done'
  }

  observe(frame: HostFrame): void {
    if (frame.kind !== 'event' || !Array.isArray(frame.args)) return
    if (frame.channel === 'tab:closed') {
      const tabId = frame.args[0]
      if (typeof tabId !== 'string') return
      this.blocks.delete(tabId)
      // Clients may reuse both identifiers for another chat after closing this tab.
      for (const [key, owner] of this.applied) if (owner === tabId) this.applied.delete(key)
      return
    }
    if (frame.channel !== 'session:submission') return
    const [tabId, update] = frame.args as [unknown, Record<string, unknown> | undefined]
    if (typeof tabId !== 'string' || !update || typeof update.id !== 'string' || !update.id) return
    if (!update.rejected || update.snapshot || update.actionRejected || update.kept !== undefined) return
    const key = JSON.stringify([tabId, update.id])
    if (this.applied.has(key) || this.kept?.saved?.(tabId, update.id) !== undefined) return
    this.applied.set(key, tabId)
    this.returning(tabId)
    if (this.applied.size > MAX_APPLIED) this.applied.delete(this.applied.keys().next().value!)
    const checked = this.claim(tabId, update.id) ?? draftOf(update.restore) ??
      { draft: { text: typeof update.text === 'string' ? update.text : '', attachments: [] }, unrestored: [] }
    if (checked.unrestored.length) this.notice(tabId, unrestoredNotice(checked.unrestored))
    const value = { text: withoutBridgeContext(checked.draft.text), attachments: checked.draft.attachments }
    if (!value.text && !value.attachments.length) return
    let reason: string
    try {
      if (this.prepend(tabId, value, { kind: 'refusal', ids: [update.id] })) return
      reason = 'the input changed meanwhile'
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error)
    }
    // The input keeps what it holds (most often: together they exceed what a
    // draft holds). The refused message is not dropped: the host keeps it
    // whole and the views offer it back.
    this.kept?.keep(tabId, update.id, checked.draft)
    this.kept?.notice(tabId, { id: update.id, state: 'cancelled', rejected: true, cancelable: false,
      kept: { bytes: Buffer.byteLength(value.text) },
      warning: `The refused message (${formatBytes(Buffer.byteLength(value.text))}) was not put back into the input, ` +
        `which already holds text (${reason}). It is kept: clear or shorten the input, then press Put back.` })
  }
}
