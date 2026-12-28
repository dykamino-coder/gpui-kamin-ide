import type { JsonlEntry } from './transcript-model.js'

/** A transcript record as the server sends it: its place in the file rides along. */
export interface SentRecord extends JsonlEntry {
  _pos?: number
  _posEnd?: number
  _ord?: number
  /** No record of the chat lies between this byte and the record: a page of the
   *  newest records starts here, and one that is held before it may be missing. */
  _since?: number
  /** The revision of a subagent's file (subagent-cache.ts). */
  _agentRev?: string
}
