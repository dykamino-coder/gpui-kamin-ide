// A refused message returns to the composer through its host: the host keeps
// every refused draft (text and attachments) until a composer claims it, and a
// claim takes it. So the draft comes back once, also into a view that was
// reloaded while the message was in flight and never saw it sent.
//   host with a draft store (the browser workspace and the KaminIDE panel):
//                  the host writes the tab's stored draft itself (every view
//                  sees it through the draft port), the view does nothing, so
//                  no reload or closed panel can lose or repeat it;
//   host without:  this view claims from the host and writes its draft.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { withoutBridgeContext } from '../utils/bridge-context'
import { inputDraftPort } from './input-draft-port'
import { returnToDraft } from './draft-owner'
import { setRefusalRestorer } from '../signals/submissions'

const operation = (id: string): string => `submission:${id}:restore`

// A host with nothing kept for the tab may answer with no list at all.
function put(tabId: string, items: Array<{ id: string; draft: WorkspaceDraft }> | null | undefined): void {
  for (const { id, draft } of items ?? [])
    returnToDraft(tabId, operation(id), { text: withoutBridgeContext(draft.text), attachments: draft.attachments })
}

export function installRefusalRestores(bridge: KaminBridgeApi): {
  claimPending(tabIds: readonly string[]): void
  dispose(): void
} {
  const claim = (tabId: string, ids?: string[]): Promise<Array<{ id: string; draft: WorkspaceDraft }>> =>
    typeof bridge.claimRefusalRestores === 'function'
      ? Promise.resolve(bridge.claimRefusalRestores(tabId, ids))
      : Promise.reject(new Error('claimRefusalRestores is not available'))
  setRefusalRestorer((tabId, id, own) => {
    if (inputDraftPort()) return
    claim(tabId, [id]).then(
      (items) => put(tabId, items),
      // A host without the store: only the view that sent it knows the draft.
      () => { if (own) returnToDraft(tabId, operation(id), own) },
    )
  })
  return {
    claimPending(tabIds) {
      if (inputDraftPort()) return
      for (const tabId of tabIds) claim(tabId).then((items) => put(tabId, items), () => {})
    },
    dispose() { setRefusalRestorer(undefined) },
  }
}
