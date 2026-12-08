import type { WorkspaceDraft } from './workspace-draft.js'

/** What the returns of a tab put at the top of its draft so far. */
export interface ReturnedBlock { text: string; attachments: number }
const join = (a: string, b: string): string => a && b ? `${a}\n${b}` : a || b
/** A returned message was written before what the composer holds now, so it
 * goes in front of it; returns that follow each other keep their own order
 * (after the block the previous ones put there, while it is unedited).
 * One rule for every draft owner: the native composer and the browser host. */
export function withReturned(draft: WorkspaceDraft, returned: WorkspaceDraft, block?: ReturnedBlock):
  { draft: WorkspaceDraft; block: ReturnedBlock } {
  const continues = !!block && draft.text.startsWith(block.text) && block.attachments <= draft.attachments.length
  const head = continues ? block!.text : ''
  let rest = draft.text.slice(head.length)
  if (head && rest.startsWith('\n')) rest = rest.slice(1)
  const at = continues ? block!.attachments : 0
  const held = new Set(draft.attachments.map(item => item.path))
  const fresh = returned.attachments.filter(item => !held.has(item.path))
  const text = join(head, returned.text)
  return {
    draft: { text: join(text, rest), attachments: [...draft.attachments.slice(0, at), ...fresh, ...draft.attachments.slice(at)] },
    block: { text, attachments: at + fresh.length },
  }
}
