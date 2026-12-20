/** The HTML revision can survive Reload; the native page epoch cannot. */
export type DocumentFailure = "page closing" | "transport failed"
interface Failure { reason: DocumentFailure; refused: number }
interface DocumentState { document: string; epoch?: number; failure?: Failure }

export class WebviewDocumentState {
  private readonly owners = new Map<string, DocumentState>()

  failure(owner: string, document: string): Failure | undefined {
    const state = this.owners.get(owner)
    return state?.document === document ? state.failure : undefined
  }

  acceptsFailure(owner: string, document: string, epoch?: number): boolean {
    const state = this.owners.get(owner)
    return epoch === undefined || state?.document !== document || state.epoch === undefined || epoch >= state.epoch
  }

  fail(owner: string, document: string, reason: DocumentFailure, epoch?: number): boolean {
    const previous = this.owners.get(owner)
    const state = previous?.document === document ? previous : { document }
    if (epoch !== undefined) state.epoch = epoch
    this.owners.set(owner, state)
    if (state.failure) return false
    state.failure = { reason, refused: 0 }
    return true
  }

  loaded(owner: string, document: string, epoch: number): boolean {
    const state = this.owners.get(owner)
    if (state?.document === document && state.epoch !== undefined && epoch <= state.epoch) return false
    this.owners.set(owner, { document, epoch })
    return true
  }

  revive(owner: string, document: string): void {
    const state = this.owners.get(owner)
    // Compatibility with shells that only announce closing: ordinary messages
    // prove reopening, but cannot revive a terminal transport failure.
    if (state?.document === document && state.failure?.reason === "page closing") delete state.failure
  }

  delete(owner: string): void { this.owners.delete(owner) }
}
