// What Send does with the composer's text for the tab's connection state.
//
// While the chat reconnects (a Bridge server restart, a network blip) the
// message goes to the host: it waits there for the chat's own conversation and
// is sent once it is back, or returns to the composer with the reason. Before,
// Send did nothing at all in that state and the user was not told why.

export type SendGate = 'send' | 'wait' | 'not-connected'

export const NOT_CONNECTED_WARNING =
  'Message not sent: the chat is not connected. Your text stays in the composer; reconnect the chat to send it.'

/** Send pressed while the view still loads the chat: the message is held and
 *  goes by itself once it can, and the composer says so meanwhile. */
export const HELD_SEND_NOTICE = 'Your message will be sent as soon as the chat has loaded.'

/** Held this long without the chat becoming ready: the text goes back to the
 *  user's hands with the reason, never waits silently. */
export const HELD_SEND_LIMIT_MS = 60_000
export const HELD_SEND_EXPIRED = 'Message not sent: the chat did not connect. Your text stays in the composer; send it again when the chat is connected.'

/** `notReady`: the view is switching tabs or still downloading the transcript
 *  (the text stays; Send works a moment later). */
export function sendGate(status: string, notReady: boolean, waking = false): SendGate {
  if (notReady) return 'wait'
  // A restored (dormant) chat reads as disconnected until the wake its first
  // keystroke asked for has started connecting it: it waits, it is not
  // refused (after a restart Enter came before the wake in about half the runs).
  if (waking && status === 'disconnected') return 'wait'
  if (status === 'disconnected' || status === 'error') return 'not-connected'
  return 'send'
}

/** The composer looks unavailable only where Send does not take the message.
 *  A held message goes by itself, so it does not count. */
export function refusesSend(gate: SendGate, refusal: unknown, tab?: { resumeNotFound?: boolean }): boolean {
  return gate === 'not-connected' || !!refusal || !!tab?.resumeNotFound
}
