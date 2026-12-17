import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

/** What a view knows of a message it shows. */
export interface ShownMessage {
  id: string
  text?: string
  draft?: WorkspaceDraft
  /** Its text is only the start (a receipt preview): the host has the whole. */
  truncated?: boolean
}

/** The whole draft of a message, for editing it or taking it back. A view that
 *  sent it has it; a reloaded view has only a preview of a long one and asks
 *  the host. Undefined when the host cannot give it: the caller must not put a
 *  part of the text in its place. */
export async function wholeDraft(
  bridge: Pick<KaminBridgeApi, 'submissionDraft'>,
  tabId: string,
  message: ShownMessage,
): Promise<WorkspaceDraft | undefined> {
  if (message.draft) return message.draft
  if (!message.truncated) return { text: message.text ?? '', attachments: [] }
  try {
    return (await bridge.submissionDraft?.(tabId, message.id)) ?? undefined
  } catch {
    return undefined
  }
}
