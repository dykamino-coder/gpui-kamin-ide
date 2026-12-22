import {
  beginSubmissionDelivery,
  publishSubmission,
  registerSubmission,
  replaySubmissionReceipt,
  setSubmissionNotice,
  setSubmissionSentAsFile,
} from './submission-receipts'
import { acceptsInput } from './prompt-wait'
import type { PtySession } from '../types/pty'
import { getSessionInputSnapshot, whenPromptReady } from './session-input-coordinator'
import { inputBudget } from './session-input-budget'
import { sessionCliControl } from './session-cli-control'
import {
  acknowledgeTurnContext,
  peekTurnContext,
  pendingNativeDelivery,
  releaseTurnContext,
} from '../conversation/conversation'
import type { PrepareSubmission } from './cli-submissions'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { LONG_MESSAGE_FILE_BYTES } from '@kamin/bridge-submissions'
import { withContextBlock, withLeadingContextBlock } from '../engine/handoff'
import { peekEffortNote } from './effort-note'
import { peekModelSwitchNote } from './model-switch-note'
import { peekServerStartNote } from './mcp-start-report'
import { applyTypedEffort, applyTypedModel } from './typed-effort'
import { localCommandResponse } from './local-command-responses'
import { deliveredInvocation } from './user-components'
import { deriveSessionTitle, parseRenameCommand } from './session-rename'
import { titleSnippet } from './session-title'
import { sendToClient, publishSessionTitle, deliverText } from './session-io'
import { prepareMessageFile } from './message-file'

/**
 * Submit a full user message through the per-session input coordinator:
 *   1. Clear the current line, then send the bracketed-paste envelope (with any
 *      bare CR normalized to LF so it never commits mid-paste).
 *   2. Subscribe to PTY output. Every chunk pushes a 80ms "quiet" timer
 *      forward. The first 80ms of silence after the paste write means the
 *      CLI has finished rendering the paste echo / input-buffer redraw →
 *      send exactly one CR.
 *   3. A hard ceiling of 2000ms guarantees an eventual Enter if no echo arrives.
 *      Raw input and additional submissions stay serialized around this unit.
 */
export function submitTextToSession(
  session: PtySession,
  text: string,
  submissionId?: string,
  context?: unknown,
  preparedFileText?: string,
): void {
  if (submissionId) registerSubmission(session, submissionId, text, context)
  const pendingHistory = !!session.conversation && pendingNativeDelivery(session.conversation)
  if (!acceptsInput(session) || pendingHistory) {
    // Without a receipt the client keeps its optimistic Queued bubble forever.
    if (submissionId)
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        warning: pendingHistory
          ? 'Native continuation is pending; this message was not delivered. Resume the conversation to retry.'
          : 'Session is not running; this message was not delivered.',
        createdAt: Date.now(),
      })
    return
  }
  session.lastActivityAt = new Date()
  if (submissionId && replaySubmissionReceipt(session, submissionId)) return
  if (localCommandResponse(session, text, submissionId)) {
    // The optimistic composer hid readiness, but no line reached this CLI.
    // Reassert the driver's current state, including a busy turn or dialog.
    sessionCliControl(session)?.snapshot()
    return
  }
  // From here on Bridge holds the message until it reaches the CLI (a gate,
  // a queue, a prompt that has not come): it takes its place in the session's
  // input budget first, or goes back to its sender with the reason.
  if (submissionId) {
    const refused = inputBudget(session).hold(submissionId, text)
    if (refused) {
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        warning: refused,
        createdAt: Date.now(),
      })
      return
    }
  }
  // Messages sent while the first turn waits for the CLI keep their order.
  const gate = firstTurnGates.get(session)
  if (gate) {
    void gate.then(() => submitTextToSession(session, text, submissionId, context, preparedFileText))
    return
  }
  if (!preparedFileText && !TERMINAL_COMMAND.test(text) && Buffer.byteLength(text, 'utf8') > LONG_MESSAGE_FILE_BYTES) {
    const root = session.conversation?.dir ?? session.settingsDir
    const ready = (
      root ? prepareMessageFile(root, text) : Promise.reject(new Error('Session upload directory is unavailable'))
    )
      .then((input) => {
        firstTurnGates.delete(session)
        if (submissionId) setSubmissionSentAsFile(session, submissionId)
        submitTextToSession(session, text, submissionId, context, input)
      })
      .catch((error) => {
        firstTurnGates.delete(session)
        if (submissionId)
          publishSubmission(session, {
            type: 'session:submission',
            sessionId: session.id,
            id: submissionId,
            text,
            state: 'cancelled',
            rejected: true,
            cancelable: false,
            createdAt: Date.now(),
            warning: `Not sent: could not save the complete message file. ${error instanceof Error ? error.message : String(error)}`,
          })
      })
    firstTurnGates.set(session, ready)
    return
  }
  // A local status read consumes neither a turn nor its pending handoff.
  if (session.agentInput?.showStatus && text.trim() === '/status') {
    if (submissionId) beginSubmissionDelivery(session, submissionId)
    session.agentInput.showStatus(text, submissionId)
    return
  }
  let deliveryText: string
  let invocation: ReturnType<typeof deliveredInvocation>
  try {
    invocation = deliveredInvocation(session, text, submissionId)
    deliveryText = invocation?.input ?? preparedFileText ?? text
    if (invocation?.notice && submissionId) setSubmissionNotice(session, submissionId, invocation.notice)
  } catch (error) {
    if (submissionId)
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        createdAt: Date.now(),
        warning: error instanceof Error ? error.message : String(error),
      })
    return
  }
  // The first turn of an engine that joined the conversation carries the
  // history as a hidden block (conversation/conversation.ts, handoff.ts).
  // Receipts keep the user's own text: it is the client's submission
  // identity (the browser workspace persists it with its digest), and the
  // block is the engine's input only.
  // A typed `/effort <level>` is the selector's live change (typed-effort.ts);
  // a live `/effort` since the last message adds the current level (effort-note.ts).
  applyTypedEffort(session, text, (msg) => sendToClient(session.ws, msg))
  // A typed `/model <name>` stays the CLI's own (typed-effort.ts applyTypedModel).
  applyTypedModel(session, text, (msg) => sendToClient(session.ws, msg))
  // Antigravity CLI rejects bare `/rename` with an error ("Please provide a new
  // name for the conversation."). Derive a title from the conversation and
  // forward `/rename <title>` so the magic-wand button and bare `/rename` work
  // like Claude without surfacing a CLI error.
  if (capabilitiesOf(session.engine)?.bareRenameRejected === true && !invocation) {
    const rename = parseRenameCommand(deliveryText)
    if (rename) {
      const explicit = Boolean(rename.name)
      const targetTitle = rename.name || deriveSessionTitle(session)
      if (targetTitle) {
        deliveryText = `/rename ${targetTitle}`
        // Explicit `/rename <name>` locks custom precedence; bare `/rename` uses
        // `ai` rank so agy's own regenerated title can still refine it later.
        publishSessionTitle(session, targetTitle, explicit ? 'custom' : 'ai')
        if (explicit) (session as PtySession & { onCustomTitle?: (t: string) => void }).onCustomTitle?.(targetTitle)
      }
    }
  }
  // A slash command goes to the CLI, not to the model: with the block after it
  // the CLI reads a prompt (agy answered "/compact" + history as a turn, live
  // 02.12) or command arguments, so the history waits for the next message.
  // A user command expanded for the model is a message, not a CLI command.
  const command = !invocation && TERMINAL_COMMAND.test(deliveryText)
  const prepare: PrepareSubmission = () => {
    const ref = session.conversation
    const handoff = ref && !command ? peekTurnContext(ref, submissionId) : null
    const notes = [peekEffortNote, peekModelSwitchNote, peekServerStartNote].map((peek) => peek(session, deliveryText))
    const blocks = [handoff, ...notes.map((note) => note?.text ?? null)].filter((b): b is string => !!b)
    const context = blocks.length ? blocks.reduce((acc, next) => withContextBlock(acc, next)) : null
    // An expanded command keeps one hidden region before the user's text, so
    // the chat strips it as one block (webview shared/bridge-context.ts).
    const input = invocation
      ? context
        ? withLeadingContextBlock(text, withContextBlock(invocation.block, context))
        : invocation.input
      : context
        ? withContextBlock(deliveryText, context)
        : deliveryText
    return {
      text: input,
      accepted: () => {
        // Only accepted user input supplies a blank chat's fallback title.
        const title = !command && !session.sessionTitle ? titleSnippet(text) : null
        if (title) publishSessionTitle(session, title, 'fallback')
        if (ref && handoff) acknowledgeTurnContext(ref, handoff, submissionId)
        for (const note of notes) note?.accepted()
      },
      released: () => {
        if (ref && submissionId) releaseTurnContext(ref, submissionId)
      },
    }
  }
  if (session.conversation && !command && peekTurnContext(session.conversation)) {
    // A multi-line paste needs the CLI's prompt up (see whenPromptReady).
    if (!session.agentInput && !sessionCliControl(session) && !getSessionInputSnapshot(session).promptReady) {
      const ready = whenPromptReady(session, FIRST_TURN_PROMPT_WAIT_MS).then(() => {
        firstTurnGates.delete(session)
        deliverText(session, text, submissionId, prepare, deliveryText)
      })
      firstTurnGates.set(session, ready)
      return
    }
    return deliverText(session, text, submissionId, prepare, deliveryText)
  }
  deliverText(session, text, submissionId, prepare, deliveryText)
}

/** A joining Claude session's first turn waits at most this long for the prompt. */
const FIRST_TURN_PROMPT_WAIT_MS = 10_000
const firstTurnGates = new WeakMap<PtySession, Promise<void>>()
