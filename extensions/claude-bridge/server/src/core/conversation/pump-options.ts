import type { LineAnchor } from './pump-anchor'
import type { CorruptLine } from './skipped-lines'
import type { UnifiedLog } from './unified-log'

export interface PumpPosition {
  file: string | null
  pos: number
  tail?: LineAnchor
}

export interface SegmentPumpOptions {
  /** Slug directory holding the segment's native transcript(s). */
  dir: string
  log: UnifiedLog
  from: PumpPosition
  /** Segment-local translations, including earlier points of this native session. */
  joinFor?: (key: string) => string | undefined
  /** Native files modified before this are not the segment's (ms). */
  since: number
  onProgress?: (position: PumpPosition) => void
  onCopiedRange?: (range: { from: number; to: number }) => void
  /** Native session id, from the transcript file name. */
  onNativeId?: (id: string) => void
  /** After the final copy of stop(). */
  onStop?: (position: PumpPosition) => void
  /** A complete line that is not JSON: skipped, with its byte range. */
  onCorruptLine?: (line: CorruptLine) => void
  /** Whether a newer transcript of `dir` continues the segment (default: any). */
  accepts?: (nativeId: string) => boolean
  now?: () => number
  /** Source bytes per timer pass (PASS_BYTES). */
  passBytes?: number
  /** Longest line that is parsed (MAX_LINE_BYTES). */
  maxLineBytes?: number
}
