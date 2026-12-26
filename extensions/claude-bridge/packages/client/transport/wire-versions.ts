// Which wire each Bridge channel speaks: one number per channel. The opener
// sends its number in its first frame or request; the other side answers with
// the number both speak (the lower one) and refuses, visibly and typed, a peer
// it cannot read. A peer that sends no number (Bridge 1.0.182 and older) speaks
// version 1 of every channel.
//
// A number rises only when a frame or route changes shape so that an older
// peer would misread it. A new optional field or a new frame type an older
// reader drops does not raise it. The session's feature numbers
// (protocolVersion, submissionWire, sessionEndProtocol, codexHookProtocol) stay
// as they are inside session wire 1.

/** The newest wire of each channel this build speaks. */
export const WIRE = {
  /** The session socket (client library <-> server). */
  session: 1,
  /** The browser workspace socket (page <-> workspace host). */
  workspace: 1,
  /** The dashboard feed socket. */
  dashboard: 1,
  /** A dashboard console socket. */
  console: 1,
  /** The Bridge HTTP API (`X-Bridge-Wire` on a request and its answer). */
  http: 1,
  /** KaminIDE host <-> page IPC: one bundle, so the number is only reported. */
  page: 1,
} as const

/** The oldest wire of each channel this build still speaks. */
export const WIRE_OLDEST: { readonly [C in WireChannel]: number } = {
  session: 1,
  workspace: 1,
  dashboard: 1,
  console: 1,
  http: 1,
  page: 1,
}

export type WireChannel = keyof typeof WIRE

/** The HTTP header that carries the number, on a request and on its answer. */
export const WIRE_HEADER = 'X-Bridge-Wire'

/** Why a peer was refused: the channel, what this side speaks and what the peer said. */
export interface WireRefusal {
  readonly kind: 'wire-refused'
  readonly channel: WireChannel
  readonly oldest: number
  readonly newest: number
  /** What the peer sent, as it came (a number, or something that is not one). */
  readonly theirs: unknown
  /** One line a person can read. */
  readonly message: string
}

export type WireAgreement = { readonly ok: true; readonly version: number } | { readonly ok: false; readonly refusal: WireRefusal }

/** The peer's number: absent is 1 (a peer older than numbered wires); null when it is not a wire number. */
export function peerWire(value: unknown): number | null {
  if (value === undefined || value === null) return 1
  if (typeof value === 'string' && /^[1-9][0-9]{0,8}$/.test(value)) return Number(value)
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null
}

/** How every refusal of \channel\ begins: a held refusal is known by it after the frame is gone. */
export function wireRefusalPrefix(channel: WireChannel): string {
  return `Bridge ${channel} wire `
}

function refused(channel: WireChannel, theirs: unknown, reason: string): WireAgreement {
  const oldest = WIRE_OLDEST[channel], newest = WIRE[channel]
  const speaks = oldest === newest ? `${newest}` : `${oldest}-${newest}`
  return {
    ok: false,
    refusal: { kind: 'wire-refused', channel, oldest, newest, theirs, message: `${wireRefusalPrefix(channel)}${speaks} cannot talk to a peer that ${reason}. Update the older side.` },
  }
}

/** The answering side: the number both speak (the lower one), or a refusal
 *  when the opener's number is not one or is older than this side still reads. */
export function agreeWire(channel: WireChannel, offered: unknown): WireAgreement {
  const theirs = peerWire(offered)
  if (theirs === null) return refused(channel, offered, `sent wire ${JSON.stringify(offered)}`)
  if (theirs < WIRE_OLDEST[channel]) return refused(channel, offered, `speaks wire ${theirs}`)
  return { ok: true, version: Math.min(theirs, WIRE[channel]) }
}

/** The opening side, reading the answer: the agreed number, or a refusal when
 *  the answer names a wire this side does not speak. */
export function readWireAnswer(channel: WireChannel, answered: unknown): WireAgreement {
  const theirs = peerWire(answered)
  if (theirs === null) return refused(channel, answered, `answered wire ${JSON.stringify(answered)}`)
  if (theirs < WIRE_OLDEST[channel] || theirs > WIRE[channel]) return refused(channel, answered, `answered wire ${theirs}`)
  return { ok: true, version: theirs }
}

/** A refusal carried in a frame or an answer body, read back; null when there is none. */
export function readWireRefusal(value: unknown): WireRefusal | null {
  const r = value as Partial<WireRefusal> | null | undefined
  return r && r.kind === 'wire-refused' && typeof r.channel === 'string' && r.channel in WIRE && typeof r.message === 'string'
    && typeof r.oldest === 'number' && typeof r.newest === 'number'
    ? (r as WireRefusal)
    : null
}
