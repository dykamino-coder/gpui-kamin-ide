// What the conversation digest keeps of a log, and what one line adds to it.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { asTurnEntry } from '../conversation/turn-entries'
import { withoutContextBlocks } from './context-block'
import { TurnDigest, type DigestState } from './turn-digest'

/** Line index stride (one offset per STRIDE lines). */
export const DIGEST_STRIDE = 1024
const REQUEST_CHARS = 200

export interface Pointer {
  /** Line number in the log (the index every chat tool uses). */
  line: number
  /** Byte offset of the line. */
  offset: number
  uuid: string | null
  at: string | null
}
export interface RequestPointer extends Pointer {
  text: string
}
export interface CompactionPointer extends Pointer {
  trigger: string | null
  preTokens: number | null
}
export interface SegmentPointer extends Pointer {
  engine: string | null
  model: string | null
  fromEngine?: string | null
  fromModel?: string | null
}
export interface PeriodCount {
  /** UTC hour, "YYYY-MM-DDTHH". */
  hour: string
  turns: number
  bytes: number
  /** Where the hour's first entry is. */
  line: number
  offset: number
}

export type Rec =
  | { k: 'h'; v: number; budget: number; stride: number }
  | { k: 'l'; n: number; o: number }
  | ({ k: 'u' } & RequestPointer)
  | ({ k: 'c' } & CompactionPointer)
  | ({ k: 's' } & SegmentPointer)
  | ({ k: 'p' } & PeriodCount)
  | {
      k: 'z'
      /** Lines and bytes covered; the last covered line starts at `o`, ends at `end`. */
      n: number
      end: number
      o: number
      h: string
      st: DigestState
      period: PeriodCount | null
    }

export interface Digest {
  readonly file: string
  /** Bytes of complete lines covered, and their count. */
  end: number
  lines: number
  /** offsets[k] = first byte of line k * DIGEST_STRIDE. */
  offsets: number[]
  requests: RequestPointer[]
  compactions: CompactionPointer[]
  segments: SegmentPointer[]
  periods: PeriodCount[]
  /** The open hour (not yet in `periods`). */
  period: PeriodCount | null
  handoff: TurnDigest
  /** Identity, size and mtime of the log at the last catch-up. */
  identity: string
  size: number
  mtimeMs: number
  lastStart: number
  lastHash: string
  sinceCheckpoint: number
  /** The sidecar holds every record of this digest (false: built by a read-only caller, in memory only). */
  persisted: boolean
}

export function freshDigest(file: string, budget: number): Digest {
  return {
    file,
    end: 0,
    lines: 0,
    offsets: [0],
    requests: [],
    compactions: [],
    segments: [],
    periods: [],
    period: null,
    handoff: new TurnDigest(budget),
    identity: '',
    size: 0,
    mtimeMs: 0,
    lastStart: 0,
    lastHash: '',
    sinceCheckpoint: 0,
    persisted: true,
  }
}

const ts = (e: { timestamp?: unknown }) => (typeof e.timestamp === 'string' ? e.timestamp : null)
const uuidOf = (e: { uuid?: unknown }) => (typeof e.uuid === 'string' && e.uuid ? e.uuid : null)

/** The text of a user's own request (not a tool result, meta line or side chain). */
function requestText(row: JsonlEntry): string | null {
  const e = asTurnEntry(row)
  if (e.type !== 'user' || e.isSidechain || e.isMeta) return null
  const c = e.message?.content
  const raw =
    typeof c === 'string'
      ? c
      : Array.isArray(c)
        ? c
            .filter((b) => b.type === 'text')
            .map((b) => (b as { text: string }).text)
            .join('\n')
        : ''
  const t = withoutContextBlocks(raw).replace(/\s+/g, ' ').trim()
  return t ? (t.length > REQUEST_CHARS ? `${t.slice(0, REQUEST_CHARS)}…` : t) : null
}

/** Feed one complete line; returns the records it adds. */
export function feed(d: Digest, raw: Buffer, start: number, out: Rec[]): void {
  const n = d.lines++
  d.end = start + raw.length + 1
  if (d.lines % DIGEST_STRIDE === 0) {
    d.offsets.push(d.end)
    out.push({ k: 'l', n: d.lines, o: d.end })
  }
  const text = raw.toString('utf8')
  if (!text.trim()) return
  let e: JsonlEntry & Record<string, unknown>
  try {
    e = JSON.parse(text)
  } catch {
    return
  }
  if (!e || typeof e !== 'object') return
  const turns = d.handoff.total
  d.handoff.add(e, n)
  const at = ts(e)
  const hour = at && /^\d{4}-\d\d-\d\dT\d\d/.test(at) ? at.slice(0, 13) : (d.period?.hour ?? null)
  if (hour) {
    if (d.period && d.period.hour < hour) {
      d.periods.push(d.period)
      out.push({ k: 'p', ...d.period })
      d.period = null
    }
    d.period ??= { hour, turns: 0, bytes: 0, line: n, offset: start }
    d.period.turns += d.handoff.total - turns
    d.period.bytes += raw.length + 1
  }
  const ptr = { line: n, offset: start, uuid: uuidOf(e), at }
  const request = requestText(e)
  if (request) {
    const r = { ...ptr, text: request }
    d.requests.push(r)
    out.push({ k: 'u', ...r })
  } else if (e.type === 'system' && e.subtype === 'compact_boundary') {
    const meta = e.compactMetadata as { trigger?: unknown; preTokens?: unknown } | undefined
    const r = {
      ...ptr,
      trigger: typeof meta?.trigger === 'string' ? meta.trigger : null,
      preTokens: typeof meta?.preTokens === 'number' ? meta.preTokens : null,
    }
    d.compactions.push(r)
    out.push({ k: 'c', ...r })
  } else if (e.type === 'system' && e.subtype === 'engine_switch') {
    const sw = e as { fromEngine?: unknown; fromModel?: unknown }
    const r: SegmentPointer = {
      ...ptr,
      engine: typeof e.engine === 'string' ? e.engine : null,
      model: typeof e.model === 'string' ? e.model : null,
      ...(typeof sw.fromEngine === 'string' ? { fromEngine: sw.fromEngine } : {}),
      ...(typeof sw.fromModel === 'string' || sw.fromModel === null ? { fromModel: sw.fromModel } : {}),
    }
    d.segments.push(r)
    out.push({ k: 's', ...r })
  }
}
