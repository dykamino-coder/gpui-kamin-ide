// Minimal browser example: a chat box on a page (browser.html) wired to one
// Bridge session. The page owns the DOM; this file only connects the view to
// the public entry, so the same code runs under a test without a browser.
//
//   esbuild examples/browser.ts --bundle --format=esm --platform=browser --outfile=examples/browser.js
//   then open examples/browser.html from a server the Bridge server allows.
//
// The CI bundles it for the browser platform (packages/client/test/bundle.test.ts)
// and drives startChat() against a real Bridge server
// (server/src/core/pty/client-library.e2e.test.ts).
import { BridgeSession, type SessionState, type SubmissionUpdate } from '@kamin/bridge-client'

/** What the page shows; implemented with DOM elements in browser.html. */
export interface ChatView {
  status(state: SessionState): void
  /** One message row: shown on send, updated by every receipt. */
  row(update: SubmissionUpdate): void
  /** The engine's reply as it streams; `final` once it is committed. */
  reply(messageId: string, text: string, final: boolean): void
}

export interface ChatOptions {
  serverUrl: string
  token: string
  cwd: string
  engine?: string
}

export interface Chat {
  /** Send the composer text: its id, or null when it was returned (see its row). */
  send(text: string): string | null
  close(): void
  readonly session: BridgeSession
}

export function startChat(view: ChatView, options: ChatOptions): Chat {
  const session = new BridgeSession({ ...options, label: 'browser example' })
  session.onState((state) => view.status(state))
  session.onReceipt((update) => view.row(update))
  session.onReply((reply) => !reply.replayed && view.reply(reply.messageId, reply.text, reply.final))
  session.connect()
  return {
    session,
    send: (text) => session.submit(text),
    close: () => session.close(),
  }
}
