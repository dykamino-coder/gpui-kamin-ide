import type { SubmissionDraft, WorkspaceDraft } from './wire-types.js'
export type { NavigationPanel } from './wire-types.js'
export type NavigationDraft = SubmissionDraft

export function parseNavigationDraft(value: unknown): NavigationDraft | undefined {
  if (!value || typeof value !== 'object') return undefined
  const d = value as WorkspaceDraft
  if (
    typeof d.text !== 'string' ||
    d.text.length > 2_000_000 ||
    !Array.isArray(d.attachments) ||
    d.attachments.length > 64
  )
    return undefined
  if (
    d.attachments.some(
      (a) =>
        !a ||
        typeof a.path !== 'string' ||
        !a.path ||
        typeof a.name !== 'string' ||
        typeof a.ext !== 'string' ||
        (a.dataUri !== undefined && typeof a.dataUri !== 'string'),
    )
  )
    return undefined
  return {
    text: d.text,
    attachments: d.attachments.map((a) => ({
      path: a.path,
      name: a.name,
      ext: a.ext,
    })),
  }
}
