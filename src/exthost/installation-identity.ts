// Stable content identity for executable cached pages, matching the native worker.
import { createHash } from "node:crypto"
import { lstat, open, readdir } from "node:fs/promises"
import { join } from "node:path"

const U64_BYTES = 8
const HASH_CHUNK_BYTES = 65_536

export async function installationIdentity(root: string): Promise<string | undefined> {
  try {
    if ((await lstat(root)).isSymbolicLink()) throw new Error("installation root is a symlink")
    const paths: string[] = []
    const visit = async (relative: string): Promise<void> => {
      for (const entry of await readdir(join(root, relative))) {
        const path = relative ? `${relative}/${entry}` : entry
        const kind = await lstat(join(root, path))
        if (kind.isSymbolicLink()) throw new Error(`installation contains symlink: ${path}`)
        if (kind.isDirectory()) await visit(path)
        else if (kind.isFile()) paths.push(path)
        else throw new Error(`unsupported installation entry: ${path}`)
      }
    }
    await visit("")
    paths.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    const hash = createHash("sha256")
    const integer = (n: number): void => { const bytes = Buffer.alloc(U64_BYTES); bytes.writeBigUInt64LE(BigInt(n)); hash.update(bytes) }
    const buffer = Buffer.alloc(HASH_CHUNK_BYTES)
    for (const path of paths) {
      const name = Buffer.from(path)
      integer(name.length); hash.update(name)
      const fd = await open(join(root, path), "r")
      try {
        const length = (await fd.stat()).size
        integer(length)
        let total = 0
        for (;;) {
          const { bytesRead: count } = await fd.read(buffer)
          if (count === 0) break
          total += count; hash.update(buffer.subarray(0, count))
        }
        if (total !== length) throw new Error("installation changed while fingerprinting")
      } finally { await fd.close() }
    }
    return hash.digest("hex")
  } catch (error) {
    console.warn("KaminIDE: persistent HTML disabled for unverifiable installation", root, error)
    return undefined
  }
}
