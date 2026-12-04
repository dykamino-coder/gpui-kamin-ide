/** Immutable draft ownership transferred to one addressed submission. */
export interface SubmissionContext {
  owner: { scope: string; tabId: string; generation: number }
  attachments: Array<{ id: string; path: string; name?: string; ownership: 'managed' | 'user' }>
}

/** The socket is untrusted; never retain caller-owned mutable objects. */
export function parseSubmissionContext(value: unknown): SubmissionContext | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { owner, attachments } = value as SubmissionContext
  const string = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 32_768
  if (
    !owner ||
    !string(owner.scope) ||
    !string(owner.tabId) ||
    !Number.isSafeInteger(owner.generation) ||
    owner.generation < 0 ||
    !Array.isArray(attachments) ||
    attachments.length > 64 ||
    attachments.some(
      (a) =>
        !a ||
        !string(a.id) ||
        !string(a.path) ||
        (a.name !== undefined && !string(a.name)) ||
        !['managed', 'user'].includes(a.ownership),
    ) ||
    new Set(attachments.map((a) => a.id)).size !== attachments.length
  )
    return undefined
  return {
    owner: { scope: owner.scope, tabId: owner.tabId, generation: owner.generation },
    attachments: attachments.map((a) => ({
      id: a.id,
      path: a.path,
      ownership: a.ownership,
      ...(a.name ? { name: a.name } : {}),
    })),
  }
}
