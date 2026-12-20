// The first frame of every session socket: create a chat or resume one.
import { SUBMISSION_WIRE } from '@kamin/bridge-submissions'
import { WIRE } from '../transport/wire-versions.js'
import type { SessionCreateMessage, SessionResumeFrame } from './client-frames.js'
import { historyStart } from './history.js'

/** Streaming protocol this client speaks. >=1 tells the server to send
 *  incremental `streaming:delta` frames between boundary snapshots instead of a
 *  full snapshot every tick: O(n) bytes over a turn instead of O(n^2). */
export const CLIENT_STREAM_PROTOCOL = 1

/** Terminal size the CLI starts with; views resize it after. */
export const START_COLUMNS = 120
export const START_ROWS = 40

export interface SessionStart {
  token: string
  /** Working folder of the chat; absent lets the server choose its default. */
  cwd?: string | undefined
  /** Resume this conversation; absent or null creates a new chat. */
  conversationId?: string | null
  /** Paged history from the client's copy (historyStart); default: everything, paged. */
  history?: ReturnType<typeof historyStart>
  /** The session this client had before its socket dropped. A create names it
   *  so the server keeps one session per client: it continues that session or
   *  ends it before starting another. Older servers ignore it. */
  previousSessionId?: string | undefined
  /** Further fields of the start frame (engine, model, permissions, host tools). */
  fields?: StartFrameFields
}

/** The fields only the protocol sets; a host's start fields never carry them. */
const PROTOCOL_FIELDS = ['type', 'token', 'cwd', 'cols', 'rows', 'protocolVersion', 'wire', 'history', 'noSpawnOnNotFound', 'conversationId', 'previousSessionId'] as const

/** A host's own fields of the start frame, as the server declares them. */
export type StartFrameFields = Omit<Partial<SessionCreateMessage>, (typeof PROTOCOL_FIELDS)[number] | 'submissionWire'>

/** What BridgeSessionOptions.start returns: the declared start fields, checked
 *  by their types, and any further field a newer server reads. */
export type SessionStartFields = StartFrameFields & { readonly [field: string]: unknown }

export type SessionStartFrame = SessionCreateMessage | SessionResumeFrame

/** `session:resume` asks the server not to start a new CLI when the stored
 *  conversation is missing (`session:resume-not-found` instead): a silent new
 *  chat would rebind the client to an empty conversation (INC-2026-0070). */
export function sessionStartFrame(start: SessionStart): SessionStartFrame {
  const fields: Record<string, unknown> = { ...start.fields }
  // A host's untyped extras still cannot override what the protocol sets.
  for (const key of PROTOCOL_FIELDS) delete fields[key]
  const common = {
    ...fields,
    token: start.token,
    ...(start.cwd !== undefined ? { cwd: start.cwd } : {}),
    cols: START_COLUMNS,
    rows: START_ROWS,
    protocolVersion: CLIENT_STREAM_PROTOCOL,
    // The session wire; the server answers with the one both speak.
    wire: WIRE.session,
    // Newest submission format this client reads; the server answers with its own.
    submissionWire: SUBMISSION_WIRE,
    history: start.history ?? historyStart(),
  }
  return start.conversationId
    ? {
        ...common,
        type: 'session:resume',
        noSpawnOnNotFound: true,
        conversationId: start.conversationId,
      }
    : {
        ...common,
        type: 'session:create',
        ...(start.previousSessionId ? { previousSessionId: start.previousSessionId } : {}),
      }
}
