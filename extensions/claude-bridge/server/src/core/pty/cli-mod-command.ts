import type { InputState } from './cli-mod-transport'
import type { WhenShown } from './session-paste'

export type Command =
  | { id: number; kind: 'submit' | 'steer'; text: string; submissionId?: string }
  | { id: number; kind: 'abort'; turnId: string }
  /** Enter was pressed and no turn has begun: the module drops the prompt, or rejects as too late. */
  | { id: number; kind: 'stop'; submissionId: string }
  /** `text`: what will be typed once the composer is free, so that the module knows it when it comes back;
   * `unsent`: the submission whose text before got no Enter, so that the CLI never takes it, and
   * `untyped`: nor was it typed; `exact`: the prompt that goes out for it. */
  | {
      id: number
      kind: 'arm'
      submissionId: string
      duringTurn?: true
      text?: string
      unsent?: string
      untyped?: true
      exact?: string
    }
  /** The module puts the armed text into the composer itself. */
  | { id: number; kind: 'fill'; submissionId: string }
/** These parts of what the composer held are Bridge's: the module takes them out and does not answer. */
export type Take = { id: 0; kind: 'take'; text: string; parts: [number, number][] }
/** Say once when the composer holds no text. It has no ack: each poll tells what became of it. */
export type ComposerQuestion = { id: 0; kind: 'composer' }
export type Pending = {
  command: Command
  claimed: boolean
  replay?: boolean
  fallback: () => void
  accepted?: () => void
  /** The CLI was stopped from its terminal and takes no prompt from the mod: deliver there. */
  stopped?: () => void
  /** The CLI's word: the prompt starts no turn, now or later, and no record will say so. */
  dropped?: () => void
  /** The composer holds a text of the person's: the message goes past it. */
  draft?: () => void
  progressAt?: number
  waiting?: boolean
}

/** Reports on commands the module has not answered yet; each one restarts its silence limit.
 * `waiting` and `ready` also tell what the composer does; `draft`: it holds a text that is not
 * Bridge's, which says nothing of the CLI's work. `submitted`: the CLI runs the
 * prompt's hooks, before any turn exists; a slow hook is not a silent CLI. */
export function* noteProgress(
  pending: Map<number, Pending>,
  events: unknown,
): Generator<{ sequence: number; state: InputState | 'draft' }> {
  for (const event of Array.isArray(events) ? events.slice(0, 128) : []) {
    const item = pending.get(event.id)
    if (!item?.claimed || !['submitted', 'waiting', 'ready'].includes(event.state)) continue
    item.progressAt = Date.now()
    if (event.state === 'submitted') continue
    item.waiting = event.state === 'waiting'
    yield { sequence: event.sequence, state: item.waiting ? (event.reason ?? 'dialog') : 'ready' }
  }
}

/** The module's answers. A rejected submit can have passed another plugin's gate:
 * it is not replayed, unless the CLI said it was refused before that. */
export function settleAcks(
  pending: Map<number, Pending>,
  acks: unknown,
  uncertain: (id?: string) => void,
  /** The CLI never read this submission, whatever became of the command that carried it. */
  returned: (submissionId: string) => void = () => {},
  /** Its text stands in the composer. */
  stood: (submissionId: string) => void = () => {},
): void {
  for (const ack of Array.isArray(acks) ? acks.slice(0, 128) : []) {
    if (typeof ack.returned === 'string') returned(ack.returned)
    if (typeof ack.refused === 'string') uncertain(ack.refused)
    if (typeof ack.stood === 'string') stood(ack.stood)
    const item = pending.get(ack.id)
    if (!item?.claimed) continue
    pending.delete(ack.id)
    if (!ack.rejected) item.accepted?.()
    else if (item.command.kind === 'abort' || item.command.kind === 'stop') item.fallback()
    else if (ack.draft && item.draft) item.draft()
    else if (ack.stopped && item.stopped) item.stopped()
    else if (ack.untaken && item.dropped) item.dropped()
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

export interface TerminalDelivery {
  needs(text: string): boolean
  /** `stopped`: the interrupted line is back in the composer; `filled`: waiting for `shown` puts the text there.
   * `why`: the reason nothing was sent. */
  send(
    text: string,
    done: (sent: boolean | 'waiting', why?: string) => void,
    shown?: WhenShown,
    stopped?: boolean,
    filled?: boolean,
  ): void
}

export type TypedEnds = { accepted?: () => void; dropped?: (why?: string) => void; deferred?: () => void }

/** Types the text into the composer, which an arm has found free. */
export function typing(
  terminal: TerminalDelivery,
  text: string,
  ends: TypedEnds,
  /** Whether Enter was pressed, before anyone acts on it; `waiting`: nothing was typed. */
  entered: (sent: boolean | 'waiting') => void,
  shown: WhenShown,
  stopped?: boolean,
  filled?: boolean,
): () => void {
  return () =>
    terminal.send(
      text,
      (sent, why) => {
        entered(sent)
        if (sent === 'waiting') ends.deferred?.()
        else if (sent) ends.accepted?.()
        else ends.dropped?.(why)
      },
      shown,
      stopped,
      filled,
    )
}
