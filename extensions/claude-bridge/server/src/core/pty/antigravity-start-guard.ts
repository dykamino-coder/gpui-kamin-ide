// Whether agy came up for a chat. A start that asks for a sign-in, for an
// answer in the terminal or that never ends is refused: the chat is told why,
// gets its messages back, and agy is stopped.
import { AGY_STARTUP_TIMEOUT_MS } from '../engine/antigravity-cli'
import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import type { AntigravityChat } from './antigravity-chat'
import { antigravityAccount, observeAntigravitySignIn } from './antigravity-home'
import { SIGN_IN_REFUSALS } from './antigravity-sign-in-check'
import { signInGraceMs } from './antigravity-startup-limits'
import { sendToClient } from './session-io'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.antigravity-start-guard')

export class AntigravityStartGuard {
  /** agy reported a state other than `authenticating`, or showed its prompt. */
  isStarted = false
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly chat: AntigravityChat) {}

  // agy 1.5.20 reports `authenticating` while it loads a valid token at start
  // (seen live: "not signed in … Signing in…", then the prompt) and while it
  // refreshes one later. Only the start is watched: once agy reported any
  // other state, a later `authenticating` is a refresh — or a stale status
  // run arriving late — and a failed refresh shows the sign-in link (`output`).
  authenticating(): void {
    if (this.chat.refused || this.isStarted || this.timer) return
    if (antigravityAccount(true).loggedIn === false) return this.refuse('token')
    this.timer = setTimeout(() => this.refuse('start'), signInGraceMs ?? AGY_STARTUP_TIMEOUT_MS)
    this.timer.unref()
  }

  started(): void {
    this.isStarted = true
    this.dispose()
  }

  /** Why a chat is refused (texts and what each says of the account: SIGN_IN_REFUSALS):
   *  - `output`: agy printed a sign-in link and says itself it is signed out;
   *  - `token`: agy reports `authenticating` and the shared home holds no token file;
   *  - `start`: a token exists, but agy stayed `authenticating` past its start limit;
   *  - `unverified`: agy printed the link but could not check the account. */
  // Nobody signs the server's shared account in from a chat: the first person would
  // tie their own Google account to the server. The chat gets a clear refusal without
  // the link and the code, and the process that waits for the code ends. The
  // administrator signs in from the dashboard's console (loginCommand).
  refuse(trigger: keyof typeof SIGN_IN_REFUSALS): void {
    const { chat } = this
    const { session } = chat
    if (chat.refused || chat.exited || !session) return
    const { error, signedOut } = SIGN_IN_REFUSALS[trigger]
    this.started()
    chat.diagnostic(trigger === 'start' ? 'start refusal' : 'sign-in refusal', { trigger })
    warnLog('Antigravity chat refused before its start', { sessionId: chat.launch.sessionId, trigger })
    // Console output that was not sent yet (it holds the sign-in request) is dropped.
    session.outputDebounce?.dispose()
    if (signedOut) observeAntigravitySignIn(false)
    // A signed-out account refuses every next start the same way: the
    // client keeps the reason instead of starting a session per retry.
    this.stop(error, error, signedOut ? { retry: false, engineRefusal: 'sign-in' } : { engineRefusal: 'unavailable' })
  }

  // agy reports its own questions (the folder trust dialog, a permission) as
  // Program Status `state=blocked` with the question text in `msg` (base64).
  // Before anything was typed into agy nobody in the chat sees or answers such
  // a question, and the user's message would go into it: Bridge says why the
  // chat stopped, records it and ends the CLI instead. "Typed" is Bridge's own
  // knowledge (the input it wrote), not a hook that may not arrive.
  // Not a question: agy 1.5.20 reports `blocked:kind=auth` ("Sign in required")
  // while it still loads a valid token at start (seen live 01.12 under
  // "Signing in...": agy's own log authenticated the token 0.7 s after start).
  // A signed-out account is refused by `refuse` (link, token file, timeout).
  question(fields: ReadonlyMap<string, string>): void {
    const { chat } = this
    if (chat.control?.inputSubmitted() || chat.refused || !chat.session) return
    if (fields.get('app') !== 'antigravity' || fields.get('state') !== 'blocked' || fields.get('kind') === 'auth')
      return
    const question = Buffer.from(fields.get('msg') ?? '', 'base64')
      .toString('utf8')
      .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
      .trim()
      .slice(0, 160)
    const kind = (fields.get('kind') ?? '').slice(0, 40)
    chat.diagnostic('question before the prompt', { kind, question })
    warnLog('Antigravity asked a question before its prompt', { sessionId: chat.session.id, kind, question })
    this.stop(
      `Antigravity stopped at a question Bridge cannot answer in the chat${question ? ` ("${question}")` : ''}. ` +
        'Your message was not sent to it. Ask an administrator to check the Antigravity setup of this Bridge server.',
      'Not sent: Antigravity needs an answer in the terminal before it can start.',
      // Every next start stops at the same question.
      { retry: false },
    )
  }

  /** Ends the chat with `error`. A fatal error detaches the client: its unsent
   *  messages return with `unsent` while its socket still receives receipts. */
  stop(
    error: string,
    unsent = error,
    extra: { retry?: false; engineRefusal?: 'sign-in' | 'unavailable' } = {},
    beforeError = () => {},
  ): void {
    const { chat } = this
    const { session } = chat
    if (!session) return
    chat.refused = true
    // The chat opens anew: no client joins a session that is being stopped.
    session.state = 'exiting'
    chat.control?.refuseStartup(unsent)
    beforeError()
    sendToClient(session.ws, {
      type: 'session:error',
      sessionId: session.id,
      error,
      ...extra,
      // Stopping the CLI below still runs SessionEnd through this socket; the
      // teardown finalizer ends it with session:closed.
      ...(chat.registered ? { awaitClosed: true } : {}),
    })
    chat.stopCli()
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
