import { parseNavigationDraft, type NavigationDraft } from '../../shared/navigation'

/** What a client sends with one addressed submission: the composer draft that
 *  produced it (text plus attachments). It is the one record of that draft on
 *  the server: it feeds the durable upload provenance and the draft a refusal
 *  returns, whichever view receives it. */
export interface SubmissionContext {
  original?: NavigationDraft
}

/** The socket is untrusted; never retain caller-owned mutable objects. */
export function parseSubmissionContext(value: unknown): SubmissionContext | undefined {
  if (!value || typeof value !== 'object') return undefined
  const original = parseNavigationDraft((value as { original?: unknown }).original)
  return original ? { original } : undefined
}
