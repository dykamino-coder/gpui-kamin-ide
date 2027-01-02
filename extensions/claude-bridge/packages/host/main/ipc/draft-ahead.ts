import type { WorkspaceDraftState, WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'

/** Tells the pages the draft of a chat before they draw it. A page that asked for it
 *  after the rows had drawn them over an empty field, and they jumped up when the field
 *  got its text. An empty draft moves nothing. */
export function draftAhead(read: (tabId: string) => WorkspaceDraftState | undefined,
  tell: (tabId: string, state: WorkspaceDraftWireState) => void): (tabId: unknown) => void {
  return tabId => {
    if (typeof tabId !== 'string') return
    try {
      const state = read(tabId)
      if (!state?.revision) return
      const { text, attachments } = state.value
      // A picture is a reference to its file. One that holds the picture itself is not
      // sent with every switch: a page that lacks it asks.
      tell(tabId, { ...state, value: { text, ...(attachments.some(item => item.dataUri) ? {} : { attachments }) } })
    } catch {
      // The page's own question gets the reason.
    }
  }
}
