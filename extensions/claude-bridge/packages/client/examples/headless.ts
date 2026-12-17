// Headless example: one chat on a Bridge server from a script, no IDE and no
// DOM. It uses only the public entry and the runtime's standard WebSocket
// (Node 22+, Deno, Bun, any browser).
//
//   tsx examples/run-headless.ts http://127.0.0.1:3462 <token> /work/project
//
// The CI runs runHeadless() against a real Bridge server with a scripted engine
// (server/src/core/pty/client-library.e2e.test.ts).
import { BridgeSession, type SubmissionUpdate, type TranscriptRecord } from '@kamin/bridge-client'

export interface HeadlessOptions {
  serverUrl: string
  token: string
  cwd: string
  engine?: string | undefined
  /** Each message is asked and answered; the transport is dropped once between them. */
  messages: string[]
  timeoutMs?: number
}

export interface HeadlessRun {
  conversationId: string | null
  /** Session id after the first connect and after each reconnect. */
  sessions: string[]
  receipts: SubmissionUpdate[]
  /** The engine's answer to each message. */
  answers: string[]
  /** Every connection status the session went through, in order. */
  statuses: string[]
  /** The newest page of the whole conversation, read back from the server. */
  history: TranscriptRecord[]
  /** The conversation after conversation.startNew(): none until the engine names one. */
  afterStartNew?: string | null
  /** Errors thrown by this script's own listeners (the session went on). */
  listenerErrors: string[]
}

export async function runHeadless(options: HeadlessOptions): Promise<HeadlessRun> {
  const wait = { timeoutMs: options.timeoutMs ?? 30_000 }
  const session = new BridgeSession({
    serverUrl: options.serverUrl,
    token: options.token,
    cwd: options.cwd,
    engine: options.engine,
    label: 'headless example',
  })
  const run: HeadlessRun = { conversationId: null, sessions: [], receipts: [], answers: [], statuses: [], history: [], listenerErrors: [] }
  // A bug in one of this script's listeners is reported here; the session goes on.
  session.onListenerError((error) => run.listenerErrors.push(error instanceof Error ? error.message : String(error)))
  session.onState((state) => {
    if (run.statuses.at(-1) !== state.status) run.statuses.push(state.status)
  })
  // The conversation id arrives once the engine has one: resume needs it.
  const identified = new Promise<void>((resolve) => {
    const off = session.onMessage((frame) => {
      if (frame.type !== 'session:conversation-id') return
      off()
      resolve()
    })
  })
  try {
    session.connect()
    run.sessions.push((await session.ready(wait)).sessionId)
    for (const [index, text] of options.messages.entries()) {
      if (index > 0) {
        await identified
        // A network fault: the session reconnects and resumes the same conversation.
        session.drop()
        run.sessions.push((await session.ready(wait)).sessionId)
      }
      // ask() rejects with a SessionError when the message comes back unsent.
      const id = `headless-${index}`
      run.answers.push((await session.ask(text, { ...wait, id })).text)
      run.receipts.push(await session.settled(id, wait))
    }
    run.conversationId = session.conversationId
    // Read the conversation back page by page: the newest page of the whole range.
    run.history = (await session.history.segmentPage('', '', wait)).records
    // Leave the conversation for a new one, as a shell does when resuming fails.
    session.conversation.startNew()
    run.sessions.push((await session.ready(wait)).sessionId)
    run.afterStartNew = session.conversationId
    return run
  } finally {
    session.close()
  }
}
