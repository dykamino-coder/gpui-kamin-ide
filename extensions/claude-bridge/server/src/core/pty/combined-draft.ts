import { parseNavigationDraft, type NavigationDraft } from '@kamin/bridge-submissions/navigation'

/** All attachments of all messages, or no retry when the combined draft cannot travel intact. */
export function combinedDraft(parts: { text: string; original?: NavigationDraft }[]) {
  const hasDraft = parts.some((entry) => entry.original)
  const draft = hasDraft
    ? parseNavigationDraft({
        text: parts.map((entry) => entry.original?.text ?? entry.text).join('\n\n'),
        attachments: parts.flatMap((entry) => entry.original?.attachments ?? []),
      })
    : undefined
  if (hasDraft && (!draft || draft.attachments.length > 32)) return null

  return draft
}
