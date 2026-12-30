import type { ReturnedOver, WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

/** A message that went into a draft. `asked`: the person took it back in this chat. Anything else
 *  that returns, a refusal or a message of a former run, never joins text typed meanwhile. */
export interface PutBack { id: string; value: WorkspaceDraft; asked: boolean; warning?: unknown; told?: boolean }
interface Chain { over: number; revision: number; items: Array<PutBack & { revision: number }> }

/** What came back into each draft since a page last wrote it. A page may have typed on over the
 *  revision before: its save then says so, and nothing it typed competes with what came back. */
export class ReturnedOverDrafts {
  private readonly chains = new Map<string, Chain>()

  put(owner: string, before: number, revision: number, items: readonly PutBack[], over = before): void {
    const chain = this.at(owner, before)
    this.chains.set(owner, { over: chain?.over ?? over, revision, items: [...chain?.items ?? [], ...items.map(item => ({ ...item, revision }))] })
  }

  /** The host cleared the draft of a message that was sent. No page wrote that, and nothing is left
   *  of the text at `before` either: a page may have typed on before it heard of that revision. */
  cleared(owner: string, before: number, revision: number): void { this.put(owner, before, revision, [], before - 1) }

  /** What came back over `base` and made exactly this revision, but for what the person took back. */
  beside(owner: string, revision: unknown, base: unknown): PutBack[] | undefined {
    const chain = this.chains.get(owner)
    if (!chain || chain.revision !== revision || typeof base !== 'number' || base < chain.over) return undefined
    return chain.items.filter(item => !item.asked && item.revision > base)
  }

  /** The returns that made exactly this revision. */
  private at(owner: string, revision: number): Chain | undefined {
    const chain = this.chains.get(owner)
    return chain?.revision === revision ? chain : undefined
  }

  /** The draft state a page is told, with what came back into it. `beside`: this host can keep
   *  a message beside the draft; else every one of them joins the text. */
  tell<T extends { revision: number }>(owner: string, state: T, beside: boolean): T & Partial<ReturnedOver> {
    const chain = this.at(owner, state.revision)
    if (!chain) return state
    return { ...state, over: chain.over,
      returned: chain.items.map(({ revision, value, asked }) => ({ revision, value, ...((asked || !beside) && { asked: true }) })) }
  }

  forget(owner: string): void { this.chains.delete(owner) }
}

/** Keeps messages beside a draft and writes the text they made way for. First kept, then written:
 *  a process that ends in between leaves a message twice, never none. */
export async function saveBeside<T extends { accepted: boolean }>(items: readonly PutBack[], write: (beside: string[]) => Promise<T>,
  keep: (item: PutBack) => void, undo: (item: PutBack) => Promise<unknown>): Promise<T> {
  for (const item of items) keep(item)
  let saved = false
  try {
    const result = await write(items.map(({ id }) => id))
    saved = result.accepted
    return result
  } finally {
    if (!saved) for (const item of items) await undo(item)
  }
}
