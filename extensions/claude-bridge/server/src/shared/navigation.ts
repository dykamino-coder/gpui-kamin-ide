/** A navigation result is an offer, never an instruction to overwrite a draft. */
export interface NavigationDraft {
  text: string
  attachments: Array<{ path: string; name: string; ext: string; dataUri?: string }>
}

export interface NavigationPanel {
  id?: string
  title: string
  detail: string
  cancel?: string
  choices?: Array<{ label: string; command: string }>
  restore?: { requestId: string; draft: NavigationDraft; acknowledge: string }
  restoreGrant?: { requestId: string; draft: NavigationDraft }
}

export function parseNavigationDraft(value: unknown): NavigationDraft | undefined {
  if (!value || typeof value !== 'object') return undefined
  const d = value as NavigationDraft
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
