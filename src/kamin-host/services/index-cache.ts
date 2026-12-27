import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, open, unlink } from "node:fs/promises"
import { join, sep } from "node:path"
import { renameWithRetry } from "../rename.js"
import type { IndexedFile } from "./file-index.js"

const HASH_PREFIX_LEN = 16
const CHUNK_BYTES = 262_144
const WRITE_CHARS = 524_288
const MAX_ROW = 131_072
const VERSION = "v3"
export const CACHE_FILE = "files.tsv"
let cacheRoot: string | null = null

export function initIndexCacheDir(dataDir: string): void {
  cacheRoot = join(dataDir, ".kaminide-index")
}

export function cacheDirFor(root: string): string {
  if (!cacheRoot) throw new Error("file-index: initIndexCacheDir not called")
  const hash = createHash("sha1").update(root).digest("hex").slice(0, HASH_PREFIX_LEN)
  return join(cacheRoot, hash)
}

// Linux filenames can contain row delimiters. Escape '%' first so literal
// strings such as "%09" survive exactly one decode.
function encode(value: string): string {
  if (!value.includes("%") && !value.includes("\t") && !value.includes("\r") && !value.includes("\n")) return value
  return value.replaceAll("%", "%25").replaceAll("\t", "%09").replaceAll("\r", "%0D").replaceAll("\n", "%0A")
}

function decode(value: string): string {
  if (!value.includes("%")) return value
  return value.replaceAll("%09", "\t").replaceAll("%0D", "\r").replaceAll("%0A", "\n").replaceAll("%25", "%")
}

function parseRow(line: string, prefix: string, native: string, start: number): IndexedFile | null {
  const a = line.indexOf("\t")
  const b = line.indexOf("\t", a + 1)
  if (a <= 0 || b <= a + 1 || b === line.length - 1 || line.includes("\t", b + 1)) return null
  const rel = decode(line.slice(0, a))
  if (/^\/|\/$|\/\/|(?:^|\/)\.{1,2}(?:\/|$)|\0/.test(rel)) return null
  if (sep === "\\" && /[\\:]/.test(rel)) return null
  const sizeText = line.slice(a + 1, b)
  const timeText = line.slice(b + 1)
  if (!/^\d+$/.test(sizeText) || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/.test(timeText)) return null
  const size = Number(sizeText)
  const mtimeMs = Number(timeText)
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isFinite(mtimeMs)) return null
  return { rel, abs: prefix + (sep === "/" ? rel : decode(native.slice(start, start + a))), size, mtimeMs }
}

// v3 adds a record count and a mandatory final newline. Older snapshots
// rebuild once, as they cannot distinguish a truncated file from a valid one.
export async function loadCache(root: string, current = (): boolean => true): Promise<IndexedFile[] | null> {
  const file = join(cacheDirFor(root), CACHE_FILE)
  const prefix = join(root, "./")
  const header = `${VERSION}\t${encode(root)}\t`
  const out: IndexedFile[] = []
  let expected = -1
  let rest = ""
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    const stream = createReadStream(file, { highWaterMark: CHUNK_BYTES })
    for await (const chunk of stream) {
      if (!current()) return null
      const text = rest + decoder.decode(chunk as Buffer, { stream: true })
      // Convert separators once per chunk. Replacing them separately in each
      // Windows path creates a chain of retained strings per directory level.
      const native = sep === "/" ? text : text.split("/").join(sep)
      let from = 0
      for (;;) {
        const end = text.indexOf("\n", from)
        if (end < 0) break
        if (end - from > MAX_ROW) return null
        const start = from
        const line = text.slice(start, end)
        from = end + 1
        if (expected < 0) {
          if (!line.startsWith(header)) return null
          const count = line.slice(header.length)
          expected = Number(count)
          if (!Number.isSafeInteger(expected) || expected < 0 || String(expected) !== count) return null
        } else {
          if (out.length >= expected) return null
          const entry = parseRow(line, prefix, native, start)
          if (!entry) return null
          out.push(entry)
        }
      }
      rest = text.slice(from)
      if (rest.length > MAX_ROW) return null
    }
    return !rest && !decoder.decode() && out.length === expected ? out : null
  } catch { return null }
}

export async function saveCache(root: string, list: readonly IndexedFile[], current = (): boolean => true): Promise<void> {
  const dir = cacheDirFor(root)
  await mkdir(dir, { recursive: true })
  if (!current()) return
  const temp = join(dir, `${randomUUID()}.tmp`)
  const handle = await open(temp, "wx")
  let published = false
  try {
    try {
      let block = `${VERSION}\t${encode(root)}\t${String(list.length)}\n`
      for (const file of list) {
        block += `${encode(file.rel)}\t${String(file.size)}\t${String(file.mtimeMs)}\n`
        if (block.length >= WRITE_CHARS) {
          await handle.writeFile(block)
          if (!current()) return
          block = ""
        }
      }
      if (block) await handle.writeFile(block)
    } finally {
      await handle.close()
    }
    if (!current()) return
    await renameWithRetry(temp, join(dir, CACHE_FILE))
    published = true
  } finally {
    if (!published) await unlink(temp).catch(() => { /* best effort */ })
  }
}
