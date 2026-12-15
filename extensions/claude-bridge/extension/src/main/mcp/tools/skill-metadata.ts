import { closeSync, fstatSync, openSync, readSync, opendirSync } from 'node:fs'
import { READ_NOFOLLOW, readSnapshot } from '../../../../../server/src/shared/bounded-file'
import { sameRevision, type ReadBytes } from '../../utils/file-read-cache'
import { LocalMetadata } from '../../../../../server/src/shared/local-metadata'

// Only remember a complete, single-file leaf. The parent is still enumerated
// and the file is always checked independently for edits and opt-outs.
const singleSkillLeaves = new Map<string, string>()
const MAX_LEAVES = 1024

export function rememberLeaf(location: string, revision: string) {
  if (singleSkillLeaves.size >= MAX_LEAVES) singleSkillLeaves.delete(singleSkillLeaves.keys().next().value!)
  singleSkillLeaves.set(location, revision)
}

export class SkillMetadata extends LocalMetadata {
  hasSingleSkill(location: string, revision: string): boolean {
    if (singleSkillLeaves.get(location) === revision) return true
    singleSkillLeaves.delete(location)
    if (!this.singleSkill(location)) return false
    rememberLeaf(location, revision)
    return true
  }

  // Inspect at most two entries. Mixed or noncanonical folders use the
  // normal async walker with the same entry budget and case handling.
  singleSkill(dir: string): boolean {
    const start = performance.now()
    if (!this.local || start >= this.until) return false
    try {
      const handle = opendirSync(dir, { bufferSize: 2 })
      try {
        const entry = handle.readSync()
        return entry?.name === 'SKILL.md' && entry.isFile() && !handle.readSync()
      } finally {
        handle.closeSync()
      }
    } catch {
      return false
    } finally {
      if (performance.now() - start >= 1) this.local = false
    }
  }

  // Always use the normal cache and decoder. A replaced file must not
  // become a blocking FIFO, follow a symlink or exceed the read budget.
  readonly readBytes: ReadBytes = async (file, stat) => {
    const start = performance.now()
    if (!this.local || stat.size > 8192 || start >= this.until) return readSnapshot(file, stat, true)
    let fd: number | undefined
    try {
      fd = openSync(file, READ_NOFOLLOW)
      const bytes = Buffer.allocUnsafe(stat.size + 1)
      const length = readSync(fd, bytes, 0, bytes.length, 0)
      if (length !== stat.size || !sameRevision(stat, fstatSync(fd))) throw new Error('Skill changed during scan')
      return bytes.subarray(0, length)
    } finally {
      if (fd !== undefined) closeSync(fd)
      if (performance.now() - start >= 1) this.local = false
    }
  }
}
