// The digest's file next to the log: reading it back to the newest checkpoint
// that still holds, and adding to it.
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import { LongWork } from '../utils/long-work'
import { DIGEST_STRIDE, freshDigest, type Digest, type Rec } from './digest-records'
import { TurnDigest } from './turn-digest'

/** 3: what was said to a running turn is a request too. */
const VERSION = 3

/** Work done, for tests and the bench. */
export const digestStats = { builds: 0, resumes: 0, bytesParsed: 0, recordsWritten: 0 }

export const sidecarOf = (file: string) => `${file}.idx`
const hashOf = (b: Buffer) => createHash('sha1').update(b).digest('hex').slice(0, 20)

/** A checkpoint line, parsed only when it is a candidate start point: they are
 *  most of the sidecar's bytes, and a resume needs the newest valid one. */
type Raw = { k: 'zraw'; raw: Buffer }
const CHECKPOINT_PREFIX = Buffer.from('{"k":"z"')

function parseCheckpoint(r: Raw): Extract<Rec, { k: 'z' }> | null {
  try {
    const z = JSON.parse(r.raw.toString('utf8')) as Rec
    return z.k === 'z' ? z : null
  } catch {
    return null
  }
}

async function readSidecar(file: string): Promise<{ recs: Array<Rec | Raw>; ends: number[] }> {
  let buf: Buffer
  try {
    buf = await fsp.readFile(sidecarOf(file))
  } catch {
    return { recs: [], ends: [] }
  }
  const recs: Array<Rec | Raw> = []
  const ends: number[] = []
  let pos = 0
  const work = new LongWork()
  for (let nl = buf.indexOf(10); nl !== -1; nl = buf.indexOf(10, pos)) {
    // A long conversation's sidecar is megabytes.
    if (work.over()) await work.pause()
    if (buf.subarray(pos, pos + CHECKPOINT_PREFIX.length).equals(CHECKPOINT_PREFIX)) {
      recs.push({ k: 'zraw', raw: buf.subarray(pos, nl) })
      ends.push(nl + 1)
      pos = nl + 1
      continue
    }
    try {
      recs.push(JSON.parse(buf.toString('utf8', pos, nl)) as Rec)
      ends.push(nl + 1)
    } catch {
      break // a torn record: everything after it is rebuilt
    }
    pos = nl + 1
  }
  return { recs, ends }
}

/** The whole line from `start` to `end`, when the log holds it. */
async function lineAt(fh: fsp.FileHandle, start: number, end: number): Promise<Buffer | null> {
  const buf = Buffer.allocUnsafe(end - start)
  const { bytesRead } = await fh.read(buf, 0, buf.length, start)
  return bytesRead === buf.length && buf[buf.length - 1] === 10 ? buf : null
}

async function lineMatches(fh: fsp.FileHandle, size: number, z: Extract<Rec, { k: 'z' }>): Promise<boolean> {
  if (z.end > size || z.o >= z.end) return false
  const line = await lineAt(fh, z.o, z.end)
  return !!line && hashOf(line) === z.h
}

/** The log still ends the digest's part with the same line. */
export async function lastLineHolds(fh: fsp.FileHandle, d: Digest): Promise<boolean> {
  if (d.end === 0) return true
  const line = await lineAt(fh, d.lastStart, d.end)
  return !!line && hashOf(line) === d.lastHash
}

/** Remembers the line the digest ends with. */
export async function markLastLine(fh: fsp.FileHandle, d: Digest): Promise<void> {
  const line = Buffer.allocUnsafe(d.end - d.lastStart)
  await fh.read(line, 0, line.length, d.lastStart)
  d.lastHash = hashOf(line)
}

/** The digest at the newest checkpoint that still matches the log; the
 *  sidecar is cut back to it. */
export async function loadDigest(
  file: string,
  fh: fsp.FileHandle,
  size: number,
  budget: number,
  persist: boolean,
): Promise<Digest> {
  const { recs, ends } = await readSidecar(file)
  const head = recs[0]
  let keep = -1
  let z: Extract<Rec, { k: 'z' }> | null = null
  if (head?.k === 'h' && head.v === VERSION && head.budget === budget && head.stride === DIGEST_STRIDE) {
    for (let i = recs.length - 1; i > 0; i--) {
      const r = recs[i]!
      if (r.k !== 'zraw') continue
      const parsed = parseCheckpoint(r)
      if (parsed && (await lineMatches(fh, size, parsed))) {
        keep = i
        z = parsed
        break
      }
    }
  }
  const d = freshDigest(file, budget)
  d.persisted = persist
  if (keep === -1 || !z) {
    const header: Rec = { k: 'h', v: VERSION, budget, stride: DIGEST_STRIDE }
    if (persist) await fsp.writeFile(sidecarOf(file), JSON.stringify(header) + '\n', { mode: 0o600 })
    digestStats.builds++
    return d
  }
  for (let i = 1; i <= keep; i++) {
    const r = recs[i]!
    if (r.k === 'l') d.offsets.push(r.o)
    else if (r.k === 'u') d.requests.push(strip(r))
    else if (r.k === 'c') d.compactions.push(strip(r))
    else if (r.k === 's') d.segments.push(strip(r))
    else if (r.k === 'p') d.periods.push(strip(r))
  }
  d.end = z.end
  d.lines = z.n
  d.lastStart = z.o
  d.lastHash = z.h
  d.period = z.period
  d.handoff = TurnDigest.restore(z.st)
  d.sinceCheckpoint = z.end
  if (persist && ends[keep]! < (await fsp.stat(sidecarOf(file))).size) await fsp.truncate(sidecarOf(file), ends[keep]!)
  digestStats.resumes++
  return d
}

function strip<T extends { k: string }>(r: T): Omit<T, 'k'> {
  const rest: Omit<T, 'k'> & { k?: string } = { ...r }
  delete rest.k
  return rest
}

/** Adds records and empties the list; a digest kept in memory only drops them. */
export async function appendRecords(d: Digest, records: Rec[]): Promise<void> {
  const added = records.splice(0)
  if (!added.length || !d.persisted) return
  digestStats.recordsWritten += added.length
  await fsp.appendFile(sidecarOf(d.file), added.map((r) => JSON.stringify(r)).join('\n') + '\n')
}

export function checkpoint(d: Digest, raw: Buffer): Rec {
  d.lastHash = hashOf(Buffer.concat([raw, Buffer.from('\n')]))
  d.sinceCheckpoint = d.end
  return {
    k: 'z',
    n: d.lines,
    end: d.end,
    o: d.lastStart,
    h: d.lastHash,
    st: d.handoff.snapshot(),
    period: d.period ? { ...d.period } : null,
  }
}
