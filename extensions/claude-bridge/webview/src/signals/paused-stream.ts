import { appendStreamingText, type StreamingTextDelta } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'

// Only a local pause can be undone by a delta. A final snapshot has no such marker.
const pausedBlock = Symbol('paused streaming block')
type Paused = JsonlEntryData & { [pausedBlock]?: number | undefined }

export function pauseStream(row: JsonlEntryData): Paused {
  if (!row.__streaming) return row
  return { ...row, [pausedBlock]: row.__streamingActiveBlock, __streaming: false, __streamingActiveBlock: undefined }
}

// A reconnect can continue without a fresh snapshot. Validate the block
// and offset before showing a cursor or replacing the paused row.
export function resumedStream(row: Paused | undefined, delta: StreamingTextDelta): JsonlEntryData | undefined {
  if (!row || !(pausedBlock in row)) return
  const { [pausedBlock]: active, ...rest } = row
  const entry = { ...rest, __streaming: true, __streamingActiveBlock: active }
  if (appendStreamingText(entry, delta)) return entry
}
