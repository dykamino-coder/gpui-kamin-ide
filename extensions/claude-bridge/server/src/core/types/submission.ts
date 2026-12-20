import { parseNavigationDraft } from '@kamin/bridge-submissions/navigation'

import type { SubmissionContext } from '@kamin/bridge-submissions'
export type { SubmissionContext } from '@kamin/bridge-submissions'

/** The socket is untrusted; never retain caller-owned mutable objects. */
export function parseSubmissionContext(value: unknown): SubmissionContext | undefined {
  if (!value || typeof value !== 'object') return undefined
  const original = parseNavigationDraft((value as { original?: unknown }).original)
  return original ? { original } : undefined
}
