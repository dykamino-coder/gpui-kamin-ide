// Wire contract of an MCP `elicitation/create` that an MCP server run by the
// Bridge client sends while a chat's tool call is in flight. The client relays
// the question to the Bridge server over the chat's session socket; the server
// runs the chat's Elicitation hooks, its card and its ElicitationResult hooks,
// and sends the answer back. Both sides import this file: the shapes, the
// version and the checks of incoming data live only here.
//
//   server -> client  session:created { clientElicitation: 1 }   the server runs version 1
//   client -> server  client-elicitation:request                 one question, keyed by `id`
//   client -> server  client-elicitation:cancel                  the client no longer waits
//   server -> client  client-elicitation:answer                  exactly one per request
//
// A client sends a request only to a server that advertised the version; any
// other server never receives one, and the client asks in its own dialog.
// A server that also advertises `clientElicitationReconnect: true` keeps a
// request marked `reconnect: true` across a reconnect of the same session and
// answers it on the new socket; any other request is cancelled with its socket.
// Unknown extra fields are ignored on both sides.

export const CLIENT_ELICITATION_VERSION = 1
/** The `session:created` field that advertises the version. */
export const CLIENT_ELICITATION_FEATURE = 'clientElicitation'
/** The `session:created` field that says the server keeps questions across a reconnect. */
export const CLIENT_ELICITATION_RECONNECT = 'clientElicitationReconnect'
export const CLIENT_ELICITATION_REQUEST = 'client-elicitation:request'
export const CLIENT_ELICITATION_CANCEL = 'client-elicitation:cancel'
export const CLIENT_ELICITATION_ANSWER = 'client-elicitation:answer'

/** Bounds of what one request may carry. */
export const LIMITS = {
  id: 128,
  serverName: 256,
  message: 64 * 1024,
  url: 8 * 1024,
  elicitationId: 256,
  schemaBytes: 256 * 1024,
} as const

export type ElicitationAction = 'accept' | 'decline' | 'cancel'

export interface ClientElicitationRequest {
  type: typeof CLIENT_ELICITATION_REQUEST
  v: typeof CLIENT_ELICITATION_VERSION
  /** Chosen by the client, unique per session socket. */
  id: string
  /** The MCP server's name as the client configures it: the hooks' matcher. */
  serverName: string
  mode: 'form' | 'url'
  message: string
  /** Form mode only. */
  requestedSchema?: Record<string, unknown>
  /** URL mode only: an http or https address. */
  url?: string
  elicitationId?: string
  /** The client keeps waiting across a reconnect of the same session. */
  reconnect?: true
}

export interface ClientElicitationCancel {
  type: typeof CLIENT_ELICITATION_CANCEL
  v: typeof CLIENT_ELICITATION_VERSION
  id: string
}

export interface ClientElicitationAnswer {
  type: typeof CLIENT_ELICITATION_ANSWER
  v: typeof CLIENT_ELICITATION_VERSION
  id: string
  action: ElicitationAction
  /** Only with `accept` of a form request. */
  content?: Record<string, unknown>
}

/** A refused message; `id` is set when it can still be answered. */
export interface Refusal {
  error: string
  id?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length <= max ? value : undefined

function identity(value: unknown, type: string): { id: string } | Refusal {
  if (!isRecord(value) || value.type !== type) return { error: 'not a ' + type + ' message' }
  const id = typeof value.id === 'string' && value.id && value.id.length <= LIMITS.id ? value.id : undefined
  if (!id) return { error: 'missing or invalid id' }
  if (value.v !== CLIENT_ELICITATION_VERSION) return { error: 'unsupported version ' + String(value.v), id }
  return { id }
}

function httpUrl(value: unknown): string | undefined {
  const candidate = text(value, LIMITS.url)
  if (!candidate) return undefined
  try {
    const protocol = new URL(candidate).protocol
    return protocol === 'http:' || protocol === 'https:' ? candidate : undefined
  } catch {
    return undefined
  }
}

function schema(value: unknown): Record<string, unknown> | undefined | null {
  if (value === undefined) return undefined
  if (!isRecord(value)) return null
  try {
    return JSON.stringify(value).length <= LIMITS.schemaBytes ? value : null
  } catch {
    return null
  }
}

/** Checks a request the server received. */
export function parseClientElicitationRequest(value: unknown): ClientElicitationRequest | Refusal {
  const head = identity(value, CLIENT_ELICITATION_REQUEST)
  if ('error' in head) return head
  const msg = value as Record<string, unknown>
  const { id } = head
  const serverName = text(msg.serverName, LIMITS.serverName)
  const message = text(msg.message, LIMITS.message)
  if (!serverName) return { error: 'missing or invalid serverName', id }
  if (message === undefined) return { error: 'missing or invalid message', id }
  const elicitationId = msg.elicitationId === undefined ? undefined : text(msg.elicitationId, LIMITS.elicitationId)
  if (msg.elicitationId !== undefined && elicitationId === undefined) return { error: 'invalid elicitationId', id }
  const common = { type: CLIENT_ELICITATION_REQUEST, v: CLIENT_ELICITATION_VERSION, id, serverName, message } as const
  const extra = { ...(elicitationId ? { elicitationId } : {}), ...(msg.reconnect === true ? { reconnect: true as const } : {}) }
  if (msg.mode === 'url') {
    const url = httpUrl(msg.url)
    return url ? { ...common, mode: 'url', url, ...extra } : { error: 'url mode needs an http or https url', id }
  }
  if (msg.mode !== 'form') return { error: 'unknown mode', id }
  const requestedSchema = schema(msg.requestedSchema)
  if (requestedSchema === null) return { error: 'invalid requestedSchema', id }
  return { ...common, mode: 'form', ...(requestedSchema ? { requestedSchema } : {}), ...extra }
}

/** Checks a cancellation the server received. */
export function parseClientElicitationCancel(value: unknown): ClientElicitationCancel | Refusal {
  const head = identity(value, CLIENT_ELICITATION_CANCEL)
  return 'error' in head ? head : { type: CLIENT_ELICITATION_CANCEL, v: CLIENT_ELICITATION_VERSION, id: head.id }
}

const ACTIONS: ReadonlySet<unknown> = new Set(['accept', 'decline', 'cancel'])

/** Checks an answer the client received. Content is kept only for accept. */
export function parseClientElicitationAnswer(value: unknown): ClientElicitationAnswer | Refusal {
  const head = identity(value, CLIENT_ELICITATION_ANSWER)
  if ('error' in head) return head
  const msg = value as Record<string, unknown>
  if (!ACTIONS.has(msg.action)) return { error: 'unknown action', id: head.id }
  if (msg.content !== undefined && !isRecord(msg.content)) return { error: 'invalid content', id: head.id }
  const action = msg.action as ElicitationAction
  const content = action === 'accept' && isRecord(msg.content) ? { content: msg.content } : {}
  return { type: CLIENT_ELICITATION_ANSWER, v: CLIENT_ELICITATION_VERSION, id: head.id, action, ...content }
}

export function clientElicitationAnswer(
  id: string,
  action: ElicitationAction,
  content?: Record<string, unknown>,
): ClientElicitationAnswer {
  const values = action === 'accept' && content ? { content } : {}
  return { type: CLIENT_ELICITATION_ANSWER, v: CLIENT_ELICITATION_VERSION, id, action, ...values }
}

/** Whether a `session:created` frame advertises the version this side speaks. */
export function advertisesClientElicitation(frame: unknown): boolean {
  return isRecord(frame) && frame[CLIENT_ELICITATION_FEATURE] === CLIENT_ELICITATION_VERSION
}

/** Whether a `session:created` frame says the server keeps questions across a reconnect. */
export function keepsClientElicitations(frame: unknown): boolean {
  return advertisesClientElicitation(frame) && (frame as Record<string, unknown>)[CLIENT_ELICITATION_RECONNECT] === true
}
