// Delivery uses the same rewind intervals as paged replay. The archive stays
// intact. A background sync normally has only the new lines to index.
import fs from 'node:fs/promises'
import { BranchSegments } from '@kamin/bridge-client/transcript'
import { eachLine } from '../engine/log-lines'
import { parseJsonlLine } from '../pty/jsonl-line'
import { BoundedMap } from '../utils/bounded-map'
import { markOf } from './log-lines'
import { wholeLinesEndOf, type LogItem } from './log-read'
import { logRows, logRowsOutside } from './log-rows'
import { isSwitchEntry } from './switch-record'

type Snapshot = {
  identity: string
  end: number
  mtime: number
  tail: string
  branch: BranchSegments
  linked: boolean
  root: boolean
}

const snapshots = new BoundedMap<string, Snapshot>(32)
const pending = new Map<string, Promise<BranchSegments['left']>>()

const tail = (fd: number, end: number) => markOf(fd, Math.max(0, end - 4096), end)

/** When capacity accounting reads the same rows, index them in that pass.
 * A delivery alone can resume at the last checkpoint. */
type Counter = { from: number; add: (row: LogItem) => void }

async function scan(file: string, to: number, count?: Counter): Promise<BranchSegments['left']> {
  const fh = await fs.open(file, 'r')
  try {
    const { dev, ino, birthtimeMs, size, mtimeMs } = await fh.stat()
    const identity = [dev, ino, birthtimeMs].join('/')
    if (to !== Infinity && to > size) throw new Error('Conversation journal no longer contains the requested range')
    const end = wholeLinesEndOf(fh.fd, Math.min(size, to))
    const old = snapshots.get(file)
    const reuse =
      old &&
      old.identity === identity &&
      (end > old.end || (end === old.end && old.mtime === mtimeMs)) &&
      (!count || count.from === old.end) &&
      old.tail === tail(fh.fd, old.end)
    // A partial lookback cannot establish the branch before its start.
    if (count && count.from !== 0 && !reuse) {
      for await (const row of logRows(file, count.from, to)) count.add(row)
      return []
    }
    // Take it out before mutating it. A failed read must never publish a
    // partial branch, including when an append was interrupted by a repair.
    snapshots.delete(file)
    const branch = reuse ? old.branch : new BranchSegments()
    let linked = reuse ? old.linked : false
    let root = reuse ? old.root : false
    const add = (entry: LogItem['entry'], start: number, end: number) => {
      // In flat legacy files every prompt and reply has a null parent.
      // A synthetic switch is not evidence that such a file has ancestry.
      if (entry.parentUuid && !entry.isSidechain && !isSwitchEntry(entry)) linked = true
      if (!linked && entry.type === 'user' && entry.parentUuid === null) {
        if (root) return branch.add({ ...entry, parentUuid: undefined }, start, end)
        root = true
      }
      branch.add(entry, start, end)
    }
    let through = reuse ? old.end : 0
    if (count) {
      for await (const row of logRows(file, count.from, to)) {
        add(row.entry, row.offset, row.end)
        through = row.end
        count.add(row)
      }
    } else if (through < end) {
      await eachLine(fh, through, end, (raw, start) => {
        through = start + raw.length + 1
        const entry = parseJsonlLine(raw.toString('utf8'))
        if (entry) add(entry, start, through)
      })
    }
    if (through !== end) throw new Error('Conversation changed during branch scan')
    snapshots.set(file, { identity, end, mtime: mtimeMs, tail: tail(fh.fd, end), branch, linked, root })
    return [...branch.left]
  } finally {
    await fh.close()
  }
}

/** Each delivery sees exactly its planned snapshot, including rewinds
 * outside its delta. A later append belongs to the next delivery. */
export async function abandonedRanges(file: string, to = Infinity, count?: Counter): Promise<BranchSegments['left']> {
  const previous = pending.get(file)
  const read = () => scan(file, to, count)
  const next = previous ? previous.catch(() => []).then(read) : read()
  pending.set(file, next)
  try {
    return await next
  } finally {
    if (pending.get(file) === next) pending.delete(file)
  }
}

export async function* activeRows(
  file: string,
  from = 0,
  to = Infinity,
  exclude: readonly { from: number; to: number }[] = [],
) {
  const end = to === Infinity ? (await fs.stat(file)).size : to
  const left = await abandonedRanges(file, end)
  yield* logRowsOutside(file, from, end, [...exclude, ...left.map(([from, to]) => ({ from, to }))])
}
