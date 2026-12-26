import type { JsonlEntry } from './transcript-model.js'

/** A transcript record as the server sends it: its place in the file rides along. */
export interface SentRecord extends JsonlEntry {
  _pos?: number
  _posEnd?: number
  _ord?: number
  /** The revision of a subagent's file (subagent-cache.ts). */
  _agentRev?: string
}
