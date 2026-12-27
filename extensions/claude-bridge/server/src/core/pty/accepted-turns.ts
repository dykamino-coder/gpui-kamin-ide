import type { AttachmentSend } from './attachment-rows'

type Evidence = AttachmentSend & { delivering?: boolean; recordedUuid?: string }

// Only first acceptance can change turn membership. A delayed transcript row
// or replay concerns a message whose place in the turn is already fixed.
export class AcceptedTurns<Session extends object, Entry extends Evidence> {
  private readonly turns = new WeakMap<Session, Entry[]>()
  private readonly accepted = new WeakMap<Entry, { uuid?: string; ambiguous?: boolean; unresolved?: boolean }>()
  // A late steer cannot target the turn that happened to be current when
  // the journal finally confirmed it. Remember the turn at dispatch.
  private readonly target = new WeakMap<Entry, Entry | undefined>()

  constructor(private readonly limit: number) {}

  observe(session: Session, entry: Entry, receipt: NonNullable<Evidence['receipt']>, cutIn: boolean) {
    if (receipt.rejected || receipt.localResponse !== undefined) return
    const prior = this.accepted.get(entry)
    const uuid = entry.recordedUuid ?? receipt.uuid
    if (prior) {
      if (receipt.state === 'read') {
        // This first late confirmation can fall on either side of a newer
        // turn. Discard that boundary once. Further reads are just replays.
        if (prior.unresolved) {
          this.turns.delete(session)
          prior.unresolved = false
        }
        if (prior.uuid && uuid && prior.uuid !== uuid) prior.ambiguous = true
        prior.uuid ??= uuid
      }
      return
    }
    if ((receipt.state === 'sending' || receipt.state === 'native') && cutIn && !this.target.has(entry))
      this.target.set(entry, this.turns.get(session)?.[0])
    // Terminal fallback gives no turn boundary. A replay cannot establish
    // when the engine took a message either.
    if (
      receipt.state === 'uncertain' ||
      receipt.state === 'fallback' ||
      (receipt.state === 'read' && receipt.snapshot)
    ) {
      this.accepted.set(entry, { ambiguous: true, unresolved: receipt.state !== 'read' })
      this.turns.delete(session)
      return
    }
    if (receipt.state !== 'read') return
    const previous = this.turns.get(session)
    this.accepted.set(entry, { uuid })
    if (cutIn && this.target.has(entry) && this.target.get(entry) !== previous?.[0]) {
      this.turns.delete(session)
      return
    }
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
        this.accepted.get(entry)?.ambiguous ||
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
