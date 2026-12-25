// Which native transcript files of a segment's directory the pump has not
// copied yet: the synchronous listing the copy itself uses, and the
// asynchronous one the pump's safety check uses on the event loop.
import fs from 'node:fs'
import path from 'node:path'
import { transcriptIdOf } from './native-paths'

interface Candidate {
  file: string
  time: number
}

function after(file: string, time: number, since: number, current: string | null, cursor: number): boolean {
  return !(time < since || time < cursor || (current && time === cursor && file < current))
}

const byTime = (a: Candidate, b: Candidate) => a.time - b.time || (a.file < b.file ? -1 : 1)

/** Snapshot once per pass, ordered by modification time and then by filename. */
export function successors(
  dir: string,
  since: number,
  current: string | null,
  cursor: number,
  accepts?: (nativeId: string) => boolean,
): Candidate[] {
  const files: Candidate[] = []
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  for (const name of names) {
    const id = transcriptIdOf(name)
    if (!id || accepts?.(id) === false) continue
    const file = path.join(dir, name)
    if (file === current) continue
    try {
      const st = fs.statSync(file)
      if (st.isFile() && after(file, st.mtimeMs, since, current, cursor)) files.push({ file, time: st.mtimeMs })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return files.sort(byTime)
}

export interface CopiedState {
  dir: string
  since: number
  file: string | null
  /** The current file as last read through: size -1 while bytes are owed. */
  size: number
  mtime: number
  ctime: number
  accepts?: (nativeId: string) => boolean
}

/** Whether a copy would find anything: the current file changed since it was
 * read, or the directory holds a newer transcript. Asynchronous throughout. */
export async function pendingWork(state: CopiedState): Promise<boolean> {
  const { dir, since, file, size, mtime, ctime } = state
  if (file) {
    const st = await fs.promises.stat(file).catch(() => null)
    if (st && (size < 0 || st.size !== size || st.mtimeMs !== mtime || st.ctimeMs !== ctime)) return true
  }
  const names = await fs.promises.readdir(dir).catch(() => [] as string[])
  for (const name of names) {
    const id = transcriptIdOf(name)
    if (!id || state.accepts?.(id) === false) continue
    const candidate = path.join(dir, name)
    if (candidate === file) continue
    const st = await fs.promises.stat(candidate).catch(() => null)
    if (st?.isFile() && after(candidate, st.mtimeMs, since, file, mtime)) return true
  }
  return false
}

/** A directory listing at least this often, whatever its mtime says. */
const RESCAN_MS = 5_000

/** When a directory has to be listed: its entries changed, or the periodic
 *  reconciliation is due. */
export class ListingClock {
  private mtime: number | null = null
  private at = -Infinity

  constructor(
    private readonly dir: string,
    private readonly now: () => number,
  ) {}

  /** Records the listing it allows. */
  due(): boolean {
    let mtime: number
    try {
      mtime = fs.statSync(this.dir).mtimeMs
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return false
    }
    const now = this.now()
    if (mtime === this.mtime && now - this.at < RESCAN_MS) return false
    this.mtime = mtime
    this.at = now
    return true
  }
}
