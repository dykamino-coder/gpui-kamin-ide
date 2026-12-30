// The input of each session, for the rest of the server. How it works:
// ./session-input.ts.
import type { SkillsReloadContext } from '../sync/skills-reload-telemetry'
import type { PtySession } from '../types/pty'
import type { PrepareSubmission } from './cli-submission-state'
import type { InputSubmission, SubmissionWritten } from './input-transaction'
import { closePrompt, nextPrompt } from './prompt-wait'
import { clearConfiguredInput, holdConfiguredInput } from './session-configured-input'
import { SessionInput } from './session-input'
import { clearSessionInputGuard } from './session-input-guard'
import type { Preparation } from './session-preparation'
import type { InputSurface } from './terminal-input-screen'

export { sessionInputAllowed, setSessionInputGuard } from './session-input-guard'
export type { SessionInputContext } from './session-input-guard'
export type { Preparation, PreparationControl, PreparationOutcome } from './session-preparation'
export { isTerminalResponseInput } from './typed-keys'

const inputs = new WeakMap<PtySession, SessionInput>()

function inputOf(session: PtySession): SessionInput {
  let input = inputs.get(session)
  if (!input) inputs.set(session, (input = new SessionInput(session)))
  return input
}

/** A native panel owns both physical input and semantic/mod submissions. */
export function sessionInputPanelOpen(session: PtySession): boolean {
  return !!inputs.get(session)?.composer.panelOpen
}

/** What the CLI's screen shows of its input now. */
export function reconcileSessionInputSurface(session: PtySession, surface: InputSurface): void {
  inputOf(session).show(surface)
}

/** The prompt can be busy with a command of Bridge, with no answer for the
 * person to wait for. A native turn may begin without another terminal Enter. */
export function maintenanceLine(session: PtySession, turnOpen = false): boolean {
  return inputs.get(session)?.bridgeCommand(turnOpen) ?? false
}

export function setSessionPromptReady(session: PtySession, promptReady: boolean): void {
  inputOf(session).setPromptReady(promptReady)
}

export function notifySessionAttachmentChanged(session: PtySession): void {
  inputOf(session).maintenance.schedule('reattach')
}

/** Resolves once the CLI shows its prompt (SessionStart/Stop hook, CLI mod),
 *  or after `timeoutMs`. Input typed into a CLI that has not started yet can
 *  lose its bracketed-paste markers, and a multi-line message then arrives as
 *  one submission per line. */
export function whenPromptReady(session: PtySession, timeoutMs: number): Promise<void> {
  return inputOf(session).promptReady ? Promise.resolve() : nextPrompt(session, timeoutMs)
}

/** The reason typed input would be refused now, before anything sees it. */
export function rawInputRefusal(session: PtySession, data: string): string | undefined {
  const input = inputs.get(session)
  return input ? input.refusal(data) : holdConfiguredInput(session, data, false)?.refusal
}

/** Returns the reason when typed input is refused: keys held while a message
 *  is being typed reserve their bytes in the session's input budget. */
export function writeCoordinatedInput(session: PtySession, data: string): string | undefined {
  return session.state === 'running' ? inputOf(session).type(data) : undefined
}

export function submitCoordinatedText(
  session: PtySession,
  text: string,
  written?: SubmissionWritten,
  prepare?: PrepareSubmission,
  guard?: () => boolean,
  submitKey?: string,
  shown?: Pick<InputSubmission, 'whenShown' | 'notShown' | 'filled'>,
): void {
  submitWithdrawableText(session, { text, written, prepare, guard, submitKey, ...shown })
}

/** The returned function takes the text back as long as Enter was not pressed. */
export function submitWithdrawableText(session: PtySession, submission: InputSubmission): () => boolean {
  if (session.state !== 'running') {
    submission.written?.(false)
    return () => false
  }
  const input = inputOf(session)
  input.submit(submission)
  return () => input.withdraw(submission)
}

/**
 * Work a CLI driver does at the CLI's first prompt before any message reaches
 * it. It holds the input like a submission does: messages queue, typed keys are
 * buffered, and both follow once `run` settles (PreparationOutcome). Teardown
 * aborts `ended`: `run` checks it before each of its own writes to the PTY (they
 * are not user input) and stops. Ctrl+C aborts `cancelled` and drops what was
 * held; `run` then restores the CLI's prompt before it settles.
 */
export function prepareAtFirstPrompt(session: PtySession, run: Preparation): void {
  inputOf(session).prepare(run)
}

/** One notification for the current startup command. */
export function notifyAfterPreparation(session: PtySession, ready: () => void): void {
  inputOf(session).afterPreparation(ready)
}

export function requestMaintenanceSubmission(
  session: PtySession,
  key: string,
  text: string,
  telemetry?: SkillsReloadContext,
  overlayRefreshed?: boolean,
  beforeSubmit?: () => boolean | void,
  dispose?: () => void,
  submitted?: () => void,
): void {
  const request = { text, telemetry, overlayRefreshed, beforeSubmit, dispose, submitted }
  inputOf(session).maintenance.request(key, request)
}

export function getSessionInputSnapshot(session: PtySession): ReturnType<SessionInput['snapshot']> {
  return inputOf(session).snapshot()
}

export function clearSessionInputState(session: PtySession): void {
  clearConfiguredInput(session)
  closePrompt(session)
  clearSessionInputGuard(session)
  const input = inputs.get(session)
  inputs.delete(session)
  input?.clear()
}
