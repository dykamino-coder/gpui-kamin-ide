import {
  beginSubmissionDelivery,
  submissionUploads,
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
} from '../conversation/turn-context'
import type { PrepareSubmission } from './cli-submissions'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { LONG_MESSAGE_FILE_BYTES } from '@kamin/bridge-submissions'
import { withContextBlock, withLeadingContextBlock } from '../engine/context-block'
import { peekServerStartNote } from './mcp-start-report'
import { peekModelSwitchNote } from './model-switch-note'
import { localCommandResponse } from './local-command-responses'
import { deliveredInvocation, type ComponentInvocation } from './user-components'
import { workspaceAttachments } from './conversation-media'
import { prepareInOrder, preparing, type Preparation } from './submission-expansion'
import { deriveSessionTitle, parseRenameCommand } from './session-rename'
import { titleSnippet } from './session-title'
import { publishSessionTitle, deliverText } from './session-io'
import { prepareMessageFile } from './message-file'
import { noteTextTaken } from '../hooks/hook-wake'

/** The message did not reach the CLI: its sender gets it back with the reason. */
function returnToSender(session: PtySession, id: string, text: string, warning: string): void {
  publishSubmission(session, {
    type: 'session:submission',
    sessionId: session.id,
    id,
    text,
    state: 'cancelled',
    rejected: true,
    cancelable: false,
    warning,
    createdAt: Date.now(),
  })
}

export function submitTextToSession(session: PtySession, text: string, submissionId?: string, context?: unknown): void {
  if (submissionId && preparing(session, submissionId)) return
  if (submissionId) registerSubmission(session, submissionId, text, context)
  const pendingHistory = !!session.conversation && pendingNativeDelivery(session.conversation)
  if (!acceptsInput(session) || pendingHistory) {
    // Without a receipt the client keeps its optimistic Queued bubble forever.
    if (submissionId)
      returnToSender(
        session,
        submissionId,
        text,
        pendingHistory
          ? 'Native continuation is pending; this message was not delivered. Resume the conversation to retry.'
          : 'Session is not running; this message was not delivered.',
      )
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
      returnToSender(session, submissionId, text, refused)
      return
    }
  }
  prepareInOrder(session, text, submissionId, prepareText)
}

function prepareText(entry: Preparation): void {
  const { session, text, id } = entry
  if (!TERMINAL_COMMAND.test(text) && Buffer.byteLength(text, 'utf8') > LONG_MESSAGE_FILE_BYTES) {
    const root = session.conversation?.dir ?? session.settingsDir
    if (!root) return entry.fail('Not sent: session upload directory is unavailable.')
    void prepareMessageFile(root, text)
      .then((input) => {
        if (!entry.owns()) return
        if (id) setSubmissionSentAsFile(session, id)
        expand(entry, input)
      })
      .catch((error) =>
        entry.fail(
          'Not sent: could not save the complete message file. ' +
            (error instanceof Error ? error.message : String(error)),
        ),
      )
    return
  }
  expand(entry)
}

function expand(entry: Preparation, preparedFileText?: string): void {
  const { session, text, id } = entry
  if (session.agentInput?.showStatus && text.trim() === '/status') {
    return entry.finish(() => {
      if (id) beginSubmissionDelivery(session, id)
      session.agentInput!.showStatus!(text, id)
    })
  }
  if (!entry.owns()) return
  const capture = id && submissionUploads(session, id)?.prepare(workspaceAttachments(session))
  // A cancellation may have released the next message during the workspace read.
  const invoke = () => (entry.owns() ? deliveredInvocation(session, text) : undefined)
  const invocation = capture ? capture.then(invoke) : invoke()
  const deliver = (value: ComponentInvocation | undefined) => {
    if (!entry.owns()) return
    if (id && replaySubmissionReceipt(session, id)) return entry.finish(() => {})
    submitExpanded(entry, session, text, id, value, preparedFileText)
  }
  if (invocation instanceof Promise) {
    void invocation.then(deliver).catch((error) => entry.fail(error))
  } else deliver(invocation)
}

function submitExpanded(
  entry: Preparation,
  session: PtySession,
  text: string,
  submissionId: string | undefined,
  invocation: ComponentInvocation | undefined,
  preparedFileText?: string,
): void {
  if (!acceptsInput(session) || (session.conversation && pendingNativeDelivery(session.conversation)))
    return entry.finish(() => submitTextToSession(session, text, submissionId))
  let deliveryText = invocation?.input ?? preparedFileText ?? text
  if (invocation?.notice && submissionId) setSubmissionNotice(session, submissionId, invocation.notice)
  // The first turn of an engine that joined the conversation carries the
  // history as a hidden block (conversation/turn-context.ts, handoff.ts).
  // Receipts keep the user's own text: it is the client's submission
  // identity (the browser workspace persists it with its digest), and the
  // block is the engine's input only.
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
    const notes = [peekModelSwitchNote, peekServerStartNote].map((peek) => peek(session, deliveryText))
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
    const manifest = !command && submissionId && submissionUploads(session, submissionId)?.context()
    const wrap = invocation ? withLeadingContextBlock : withContextBlock
    return {
      text: manifest ? wrap(input, manifest) : input,
      accepted: () => {
        if (!command) noteTextTaken(session, text)
        // Only accepted user input supplies a blank chat's fallback title.
        const title = !command && !session.sessionTitle ? titleSnippet(text) : null
        if (title) publishSessionTitle(session, title, 'fallback')
        if (ref && handoff) acknowledgeTurnContext(ref, handoff)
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
      void whenPromptReady(session, FIRST_TURN_PROMPT_WAIT_MS)
        .then(() => entry.finish(deliver))
        .catch((error: Error) => entry.fail(error))
      return
    }
  }
  entry.finish(deliver)
  function deliver() {
    deliverText(session, text, submissionId, prepare, deliveryText)
  }
}

/** A joining Claude session's first turn waits at most this long for the prompt. */
const FIRST_TURN_PROMPT_WAIT_MS = 10_000
