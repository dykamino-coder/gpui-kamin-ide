// Hands one message to the CLI: as the next turn, into the running one, into
// the CLI's own queue, or by the terminal when its mod is unavailable.
import type { SubmissionQueue } from './cli-submission-queue'
import { accepted, deferred, dropped } from './cli-submission-outcomes'
import { handedOff } from './cli-submission-rows'
import { final, releasePrepared, type Submission } from './cli-submission-state'
import { NOT_SHOWN } from './session-paste'
import { getSessionInputSnapshot, sessionInputAllowed, submitCoordinatedText } from './session-input-coordinator'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import type { InputSurface } from './terminal-input-screen'
import { typedText } from './typed-text'

export function deliver(queue: SubmissionQueue, item: Submission, steering: boolean): void {
  const { mod } = queue
  if (item.prepare) {
    const prepared = item.prepare()
    item.prepare = undefined
    item.released = prepared.released
    if (Buffer.byteLength(prepared.text) > 131_072) {
      releasePrepared(item) // the history it was bound to goes with the next message
      return queue.refuse(item, 'Not sent: the message with its history is too long for the terminal.')
    }
    item.text = prepared.text
    item.accepted = prepared.accepted
  }
  if (!queue.capable || !mod.healthy()) return fallback(queue, item)
  // A slash command stores no prompt row to match: it stays 'sending' until the terminal accepts it
  // (accepted() moves it to 'fallback' and commits a non-tracked command at once).
  const command = TERMINAL_COMMAND.test(item.userText)
  queue.handOver(item)
  item.state = 'sending'
  item.cutIn = (steering && !command) || undefined // a command joins no turn: it runs beside it
  item.warning = undefined
  queue.emit(item)
  if (!steering && queue.busy()) return joinNativeQueue(queue, item, command)
  queue.handOffAt = Date.now()
  if (!command) handedOff(queue, item)
  const taken = (boundary?: InputSurface) => accepted(queue, item, false, boundary)
  if (steering) {
    // The coordinator owns paste + the driver's immediate-submit key as
    // one transaction. Only a native prompt row marks this message read.
    if (
      !mod.steer!(
        item.text,
        taken,
        (why) => dropped(queue, item, why),
        item.id,
        () => deferred(queue, item),
      )
    )
      dropped(queue, item, 'Not sent: the CLI could not accept the immediate clarification.')
    return
  }
  // Only a transport that can drop a text before the CLI got it reports so.
  if (
    !mod.submit(
      item.text,
      () => fallback(queue, item),
      item.id,
      taken,
      (why) => dropped(queue, item, why),
      item.userText,
      () => deferred(queue, item),
    )
  )
    fallback(queue, item)
}

/** A turn runs and the CLI queues messages itself: this one waits there under its id. */
function joinNativeQueue(queue: SubmissionQueue, item: Submission, command: boolean): void {
  const { mod, session } = queue
  if (mod.shows) item.text = typedText(item.text)
  const disarm = () =>
    mod.arm(
      '',
      () => {},
      () => {},
    )
  const armed = () => {
    if (!queue.capable || !['sending', 'fallback'].includes(item.state)) {
      disarm()
      return
    }
    // Recheck after the handshake: console input may have arrived while it was in flight.
    if (queue.dialogEpoch()) {
      deferred(queue, item)
      return
    }
    const now = getSessionInputSnapshot(session)
    if (now.rawInputDirty || now.activeKind || now.queuedSubmissions) {
      disarm()
      dropped(queue, item, 'Not sent: terminal input changed before delivery. Check the console before resending.')
      return
    }
    let why: string | undefined
    submitCoordinatedText(
      session,
      item.text,
      (sent, boundary) => {
        if (final(item) || queue.retired) return
        if (!sent) return notTyped(queue, item, why)
        accepted(queue, item, false, boundary)
        if (!command) {
          item.state = 'native'
          queue.emit(item)
          handedOff(queue, item)
        }
        queue.letGo(item)
      },
      undefined,
      () => !queue.dialogEpoch(),
      undefined,
      { whenShown: mod.shows?.(item.id), notShown: () => (why = NOT_SHOWN) },
    )
  }
  if (!mod.arm(item.id, armed, () => fallback(queue, item), item.text)) fallback(queue, item)
}

/** The terminal did not take the text: it waits for a prompt that does, or goes back. */
function notTyped(queue: SubmissionQueue, item: Submission, why?: string): void {
  if (!sessionInputAllowed(queue.session)) deferred(queue, item)
  else dropped(queue, item, why)
}

function fallback(queue: SubmissionQueue, item: Submission): void {
  if (final(item) || item.acceptedAt !== undefined || item.terminalStarted || queue.retired) return
  if (queue.mod.holdsWhileBusy) {
    dropped(queue, item, 'Not sent: CLI delivery is unavailable. No terminal fallback was attempted.')
    return
  }
  item.terminalStarted = true
  item.text = typedText(item.text)
  item.state = 'fallback'
  item.warning = 'Bridge mod unavailable; using native terminal delivery.'
  queue.emit(item)
  queue.handOver(item)
  submitCoordinatedText(queue.session, item.text, (sent, boundary) => {
    if (sent) accepted(queue, item, true, boundary)
    else notTyped(queue, item)
  })
}
