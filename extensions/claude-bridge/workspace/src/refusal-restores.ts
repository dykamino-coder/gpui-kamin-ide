// The host owns each tab's draft, so it is the one that puts a refused
// message back into it. No page has to be open or to survive until the refusal
// arrives: every page sees the result as an ordinary draft change.
import { withReturned, type ReturnedBlock } from '../../webview/shared/draft-return.js'
import { withoutBridgeContext } from '../../webview/shared/bridge-context.js'
import { draftOf, formatBytes, unrestoredNotice, type CheckedDraft, type WorkspaceDraft, type WorkspaceDraftWireState } from '../../webview/shared/workspace-draft.js'
import type { WorkspaceDrafts } from './draft-state.js'
import type { HostFrame } from './protocol.js'

/** Refusal ids already put back, per process (a repeated frame changes nothing). */
const MAX_APPLIED = 4096

export class WorkspaceRefusalRestores {
  private readonly applied = new Set<string>()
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
      keep: (tabId: string, id: string, draft: WorkspaceDraft) => void
      notice: (tabId: string, update: Record<string, unknown>) => void
    },
    /** A refused message of the tab is on its way back to the input. */
    private readonly returning: (tabId: string) => void = () => {},
  ) {}

  observe(frame: HostFrame): void {
    if (frame.kind !== 'event' || frame.channel !== 'session:submission' || !Array.isArray(frame.args)) return
    const [tabId, update] = frame.args as [unknown, Record<string, unknown> | undefined]
    if (typeof tabId !== 'string' || !update || typeof update.id !== 'string' || !update.id) return
    if (!update.rejected || update.snapshot || update.actionRejected) return
    this.returning(tabId)
    const key = JSON.stringify([tabId, update.id])
    if (this.applied.has(key)) return
    this.applied.add(key)
    if (this.applied.size > MAX_APPLIED) this.applied.delete(this.applied.values().next().value!)
    const checked = this.claim(tabId, update.id) ?? draftOf(update.restore) ??
      { draft: { text: typeof update.text === 'string' ? update.text : '', attachments: [] }, unrestored: [] }
    if (checked.unrestored.length) this.notice(tabId, unrestoredNotice(checked.unrestored))
    const value = { text: withoutBridgeContext(checked.draft.text), attachments: checked.draft.attachments }
    if (!value.text && !value.attachments.length) return
    let reason: string
    try {
      const state = this.drafts.get(tabId)
      const next = withReturned(state.value, value, this.blocks.get(tabId))
      const result = this.drafts.update(tabId, state.revision, next.draft)
      if (result.accepted) {
        this.blocks.set(tabId, next.block)
        this.announce(tabId, result.state)
        return
      }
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
