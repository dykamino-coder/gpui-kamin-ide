export type Command =
  | { id: number; kind: 'submit' | 'steer'; text: string; submissionId?: string }
  | { id: number; kind: 'abort'; turnId: string }
  | { id: number; kind: 'arm'; submissionId: string; duringTurn?: true }
export type Pending = {
  command: Command
  claimed: boolean
  replay?: boolean
  fallback: () => void
  accepted?: () => void
  /** The CLI was stopped from its terminal and takes no prompt from the mod: deliver there. */
  stopped?: () => void
  progressAt?: number
  waiting?: boolean
}

/** The module's answers. A rejected submit can have passed another plugin's gate:
 * it is not replayed, unless the CLI said it was refused before that. */
export function settleAcks(pending: Map<number, Pending>, acks: unknown, uncertain: (id?: string) => void): void {
  for (const ack of Array.isArray(acks) ? acks.slice(0, 128) : []) {
    const item = pending.get(ack.id)
    if (!item?.claimed) continue
    pending.delete(ack.id)
    if (!ack.rejected) item.accepted?.()
    else if (item.command.kind === 'abort') item.fallback()
    else if (ack.stopped && item.stopped) item.stopped()
    else uncertain(item.command.submissionId)
  }
}

/** Submit and steer share the same once-only transport bookkeeping. */
export function promptCommand(
  id: number,
  kind: 'submit' | 'steer',
  text: string,
  fallback: () => void,
  accepted?: () => void,
  submissionId?: string,
): Pending {
  return { command: { id, kind, text, ...(submissionId ? { submissionId } : {}) }, claimed: false, fallback, accepted }
}

/** Types the text into the composer, which an arm has found free. */
export function typing(
  terminal: { send(text: string, done: (sent: boolean | 'waiting') => void, stopped?: boolean): void },
  text: string,
  ends: { accepted?: () => void; dropped?: () => void; deferred?: () => void },
  stopped?: boolean,
): () => void {
  return () =>
    terminal.send(
      text,
      (sent) => (sent === 'waiting' ? ends.deferred?.() : sent ? ends.accepted?.() : ends.dropped?.()),
      stopped,
    )
}
