// Timings and close codes of the session link, one place for every client.

/** Reconnect backoff, one policy for every client. The first retry is fast
 *  (a dropped Wi-Fi frame, a page reload, a proxy blip comes back in a
 *  fraction of a second), then 1 s, 2 s, 4 s ... capped at 30 s for an outage. */
export const RECONNECT_FIRST_MS = 250
export const RECONNECT_BASE_MS = 1000
export const RECONNECT_MAX_MS = 30_000
/** The cap while no connection opens at all, and after the network has cut one:
 *  a server that is not there is not loaded by an attempt, one that let the
 *  client in refuses nothing, and the chat is back soon after the network is. */
export const UNREACHED_MAX_MS = 5_000
/** Connections in a row that open and are gone without a word before they are
 *  of use. Three may be the network; from the next one on it is the server. */
export const CUT_EARLY_MAX = 3
/** A server can let the client in and be gone at once: a connection is of use
 *  after this long. */
export const USED_AFTER_MS = 500
/** The close code of a connection that ended without the closing handshake: no
 *  server sent it. */
export const CUT_CLOSE_CODE = 1006
const RECONNECT_MULTIPLIER = 2
/** Every delay is drawn from [step * (1 - JITTER), step]: clients that lost the
 *  same server at the same moment (a restart) spread their reconnects instead
 *  of arriving in step, and none waits longer than its step. */
export const RECONNECT_JITTER = 0.5

/** The connection must stay authenticated this long before the backoff resets:
 *  a socket that authenticates and drops seconds later (flaky link, a server
 *  that closes right after resume) would otherwise reconnect every second. */
export const STABLE_RESET_MS = 10_000

/** A socket that opened but whose session is not confirmed within this window
 *  (lost session:resume reply, slow CLI spawn under a reconnect storm) is torn
 *  down so the close path retries, instead of "Reconnecting" forever. */
export const SESSION_ESTABLISH_TIMEOUT_MS = 25_000

/** Liveness: a link that has heard nothing (no frame, no pong) for
 *  HEARTBEAT_DEAD_MS is dead and is dropped, so the reconnect resumes the
 *  session and re-sends what was in flight. A laptop suspend, a VPN drop or a
 *  NAT timeout never surface a close. An idle link is probed every
 *  HEARTBEAT_INTERVAL_MS with an application ping (`session:ping`, answered
 *  by `session:pong`). It works on every transport, including browsers, which
 *  hide protocol pings. Only against a server that does not answer it does
 *  the link fall back to protocol pings, where the transport has them. */
export const HEARTBEAT_INTERVAL_MS = 10_000
export const HEARTBEAT_DEAD_MS = 25_000
/** A stream that stops, and a message without a reply, are asked about after this pause. */
export const HEARTBEAT_QUIET_MS = 3_000
/** A question without an answer by then: the person is told that there is no
 *  connection. Longer than a hiccup of the network or of a busy server. */
export const HEARTBEAT_ANSWER_MS = 4_000
export const PING_FRAME = { type: 'session:ping' } as const
export const PONG_TYPE = 'session:pong'

/** A socket that has not opened within this window is abandoned and retried
 *  (a stalled handshake may never report close). */
export const SOCKET_OPEN_TIMEOUT_MS = 10_000

/** The longest delay before reconnect attempt number `attempt` (0-based). */
export function reconnectStep(attempt: number, max = RECONNECT_MAX_MS): number {
  if (attempt <= 0) return RECONNECT_FIRST_MS
  return Math.min(RECONNECT_BASE_MS * Math.pow(RECONNECT_MULTIPLIER, attempt - 1), max)
}

/** Delay before reconnect attempt number `attempt` (0-based), jittered;
 *  `random` in [0, 1) (Math.random by default). */
export function reconnectDelay(attempt: number, random: () => number = () => Math.random(), max?: number): number {
  const step = reconnectStep(attempt, max)
  return Math.round(step * (1 - RECONNECT_JITTER * random()))
}

/** The server refused the token. */
export const INVALID_TOKEN_CLOSE_CODE = 4001
/** The token already has the maximum number of sessions (SessionAdmissionError `token`). */
export const SESSION_LIMIT_CLOSE_CODE = 4002
/** The client closes its sockets because its app restarts for an update: the server waits longer for it. */
export const UPDATE_CLOSE_CODE = 4010
/** The server gave this chat's session to a connection that resumed it later. */
export const SESSION_TAKEN_CLOSE_CODE = 4003
export const SESSION_TAKEN_NOTICE =
  'This chat was opened in another window, which now holds it. Choose Retry to continue it here.'

/** Why the server keeps refusing this client, from an allowlisted close code. */
export type ConnectionRefusal = 'session-limit'

/** The refusal that stays on the tab: set by a session-limit close, kept
 *  through the reconnect states that follow, cleared once the tab connects or
 *  is disconnected on purpose (BR-05B). */
export function stickyRefusal(
  previous: ConnectionRefusal | undefined,
  next: { status: string; closeCode?: number | undefined },
  intentional: boolean,
): ConnectionRefusal | undefined {
  // A new admission decision supersedes the previous refusal. Losing the
  // transport alone provides no such decision.
  if (next.status === 'authenticated' || intentional || next.closeCode === INVALID_TOKEN_CLOSE_CODE) return undefined
  if (next.closeCode === SESSION_LIMIT_CLOSE_CODE) return 'session-limit'
  return previous
}
