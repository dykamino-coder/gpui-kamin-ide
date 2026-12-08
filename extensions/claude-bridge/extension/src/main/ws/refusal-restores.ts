import type { NavigationDraft } from '../../../../server/src/shared/navigation'

/** Unclaimed refused drafts one tab keeps; the oldest go first. */
export const MAX_REFUSAL_RESTORES = 64

export interface RefusalRestore {
  id: string
  draft: NavigationDraft
}

/** A composer draft from an untrusted shape (the webview's `original`, a
 *  server receipt's `restore`), or nothing when it is not one. */
export function draftOf(value: unknown): NavigationDraft | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { text, attachments } = value as { text?: unknown; attachments?: unknown }
  if (typeof text !== 'string') return undefined
  const items = Array.isArray(attachments) ? attachments : []
  const out: NavigationDraft['attachments'] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const { path, name, ext, dataUri } = item as Record<string, unknown>
    if (typeof path !== 'string' || !path || out.some((a) => a.path === path)) continue
    const base = typeof name === 'string' && name ? name : path.split(/[\\/]/).pop() || path
    out.push({
      path,
      name: base,
      ext: typeof ext === 'string' ? ext : (/\.([^.]+)$/.exec(base)?.[1] ?? '').toLowerCase(),
      ...(typeof dataUri === 'string' ? { dataUri } : {}),
    })
  }
  return { text, attachments: out }
}

/** The one owner of a refused message's way back. The view that sent it may be
 *  gone when the refusal arrives (reload, another window); the draft waits here
 *  until a composer claims it, and a claim takes it, so it comes back once. */
export class RefusalRestores {
  private items = new Map<string, NavigationDraft>()

  note(id: string, draft: NavigationDraft): void {
    if (!id || this.items.has(id)) return
    this.items.set(id, draft)
    while (this.items.size > MAX_REFUSAL_RESTORES) this.items.delete(this.items.keys().next().value!)
  }

  claim(ids?: readonly string[]): RefusalRestore[] {
    const wanted = ids ? [...this.items.keys()].filter((id) => ids.includes(id)) : [...this.items.keys()]
    return wanted.map((id) => {
      const draft = this.items.get(id)!
      this.items.delete(id)
      return { id, draft }
    })
  }
}
