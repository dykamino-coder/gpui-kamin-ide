import type { AttachmentSend } from './attachment-rows'

type Evidence = AttachmentSend & { delivering?: boolean; recordedUuid?: string }

// Only first acceptance can change turn membership. A delayed transcript row
// or replay concerns a message whose place in the turn is already fixed.
export class AcceptedTurns<Session extends object, Entry extends Evidence> {
  private readonly turns = new WeakMap<Session, Entry[]>()
  private readonly accepted = new WeakSet<Entry>()

  constructor(private readonly limit: number) {}

  observe(session: Session, entry: Entry, receipt: NonNullable<Evidence['receipt']>, cutIn: boolean) {
    if (receipt.rejected || receipt.localResponse !== undefined || this.accepted.has(entry)) return
    // Terminal fallback gives no turn boundary. A replay cannot establish
    // when the engine took a message either.
    if (
      receipt.state === 'uncertain' ||
      receipt.state === 'fallback' ||
      (receipt.state === 'read' && receipt.snapshot)
    ) {
      this.turns.delete(session)
      return
    }
    if (receipt.state !== 'read') return
    this.accepted.add(entry)
    const previous = this.turns.get(session)
    if (!cutIn) this.turns.set(session, [entry])
    else if (previous && previous.length < this.limit) previous.push(entry)
    else this.turns.delete(session)
  }

  latest(session: Session, entries?: Iterable<Entry>) {
    const turn = this.turns.get(session)
    const retained = new Set(entries)
    // A pending native write could already have crossed a turn boundary.
    for (const { receipt, delivering } of retained) {
      if (!receipt ? delivering : ['sending', 'native', 'uncertain'].includes(receipt.state ?? '')) return []
    }
    const parts: { uuid: string; entry: Entry }[] = []
    for (const entry of turn ?? []) {
      const { receipt } = entry
      if (
        !retained.has(entry) ||
        receipt?.state !== 'read' ||
        receipt.rejected ||
        receipt.localResponse !== undefined ||
        Boolean(receipt.cutIn) !== Boolean(parts.length)
      )
        return []
      const uuid = entry.recordedUuid ?? receipt.uuid
      if (!uuid || parts.some((part) => part.uuid === uuid)) return []
      parts.push({ uuid, entry })
    }
    return parts
  }
}
