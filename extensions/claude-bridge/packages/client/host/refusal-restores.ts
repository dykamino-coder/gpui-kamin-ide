import type { WorkspaceDraft } from '@kamin/bridge-submissions'

/** Unclaimed refused drafts one tab keeps; the oldest go first. */
export const MAX_REFUSAL_RESTORES = 64

/** A draft checked against the contract, and what of it could not be kept. */
export interface CheckedDraft { draft: WorkspaceDraft; unrestored: string[] }
export interface RefusalRestore extends CheckedDraft { id: string }

/** The one owner of a refused message's way back. The view that sent it may be
 *  gone when the refusal arrives (reload, another window); the draft waits here
 *  until a composer claims it, and a claim takes it, so it comes back once.
 *  Drafts arrive checked by the library's `draftOf`. */
export class RefusalRestores {
  private items = new Map<string, CheckedDraft>()

  get empty(): boolean { return this.items.size === 0 }

  note(id: string, checked: CheckedDraft): void {
    if (!id || this.items.has(id)) return
    this.items.set(id, checked)
    while (this.items.size > MAX_REFUSAL_RESTORES) this.items.delete(this.items.keys().next().value!)
  }

  claim(ids?: readonly string[]): RefusalRestore[] {
    const wanted = ids ? [...this.items.keys()].filter((id) => ids.includes(id)) : [...this.items.keys()]
    return wanted.map((id) => {
      const { draft, unrestored } = this.items.get(id)!
      this.items.delete(id)
      return { id, draft, unrestored }
    })
  }
}
