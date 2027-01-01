import type { ItemNotification } from './protocol'

/** When the items still running began, by item id: codex reports the start and
 *  the end of an item in two notifications. */
export class ItemStarts {
  private readonly at = new Map<string, number>()

  started(n: ItemNotification, id: string): void {
    if (!id || typeof n.startedAtMs !== 'number') return
    this.at.set(id, n.startedAtMs)
    if (this.at.size > 64) this.at.delete(this.at.keys().next().value!)
  }

  /** When a finished item began. Undefined when codex did not say when it
   *  ended either: history read back later carries no times of its own. */
  finished(n: ItemNotification, id: string): number | undefined {
    const seen = n.startedAtMs ?? this.at.get(id)
    this.at.delete(id)
    const end = n.completedAtMs
    if (typeof end !== 'number') return undefined
    const took = (n.item as { durationMs?: unknown }).durationMs
    const start = seen ?? (typeof took === 'number' ? end - took : undefined)
    return start !== undefined && start >= 0 && start <= end ? start : undefined
  }
}
