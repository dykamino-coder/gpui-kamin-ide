import path from 'node:path'
import { slugDirOf } from './native-paths'

export interface ConversationRef {
  id: string
  dir: string
}

/** The conversation's unified log (its client-facing transcript). */
export function unifiedLogPath(ref: ConversationRef): string {
  return path.join(slugDirOf(ref.dir), `${ref.id}.jsonl`)
}
