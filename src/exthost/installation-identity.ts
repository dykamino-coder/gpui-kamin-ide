// Stable content identity for executable cached pages, matching the native worker.
import { createHash } from "node:crypto"
import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from "node:fs"
import { join } from "node:path"

const U64_BYTES = 8
const HASH_CHUNK_BYTES = 65_536

export function installationIdentity(root: string): string | undefined {
  try {
    if (lstatSync(root).isSymbolicLink()) throw new Error("installation root is a symlink")
    const paths: string[] = []
    const visit = (relative: string): void => {
      for (const entry of readdirSync(join(root, relative))) {
        const path = relative ? `${relative}/${entry}` : entry
        const kind = lstatSync(join(root, path))
        if (kind.isSymbolicLink()) throw new Error(`installation contains symlink: ${path}`)
        if (kind.isDirectory()) visit(path)
        else if (kind.isFile()) paths.push(path)
        else throw new Error(`unsupported installation entry: ${path}`)
      }
    }
    visit("")
    paths.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    const hash = createHash("sha256")
    const integer = (n: number): void => { const bytes = Buffer.alloc(U64_BYTES); bytes.writeBigUInt64LE(BigInt(n)); hash.update(bytes) }
    const buffer = Buffer.alloc(HASH_CHUNK_BYTES)
    for (const path of paths) {
      const name = Buffer.from(path)
      integer(name.length); hash.update(name)
      const fd = openSync(join(root, path), "r")
      try {
        const length = fstatSync(fd).size
        integer(length)
        let total = 0
        for (;;) {
          const count = readSync(fd, buffer)
          if (count === 0) break
          total += count; hash.update(buffer.subarray(0, count))
        }
        if (total !== length) throw new Error("installation changed while fingerprinting")
      } finally { closeSync(fd) }
    }
    return hash.digest("hex")
  } catch (error) {
    console.warn("KaminIDE: persistent HTML disabled for unverifiable installation", root, error)
    return undefined
  }
}
