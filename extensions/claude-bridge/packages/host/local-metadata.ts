import { lstatSync, type BigIntStats, type Stats } from 'node:fs'
import fs from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'

// Linux statfs magic values for ext, XFS, btrfs, tmpfs and overlayfs.
// Leave network mounts and unknown filesystems on async I/O.
const localTypes = new Set([0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630])

// One scan scope. Yield before each short batch and retire the fast path
// for this scan after the first slow lookup. All other filesystems use libuv.
export class LocalMetadata {
  protected local = false
  protected until = 0

  async enableLocal(root: string) {
    if (process.platform !== 'linux') return
    const info = await fs.statfs(root, { bigint: true }).catch(() => null)
    this.local = !!info && localTypes.has(Number(info.type))
  }

  async beginBatch() {
    if (!this.local) return
    await setImmediate()
    this.until = performance.now() + 1
  }

  stat(file: string, bigint: true): Promise<BigIntStats>
  stat(file: string, bigint: false): Promise<Stats>
  async stat(file: string, bigint: boolean): Promise<Stats | BigIntStats> {
    const start = performance.now()
    if (!this.local || start >= this.until) return fs.lstat(file, { bigint })
    try {
      return lstatSync(file, { bigint })
    } finally {
      if (performance.now() - start >= 1) this.local = false
    }
  }
}
