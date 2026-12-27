import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { clearIndex, ensureIndex, initIndexCacheDir, setWalkListener } from "./file-index.js"
import { findFile, findInFiles, textSearch } from "./search.js"

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kamin-search-"))
  initIndexCacheDir(root)
})
afterEach(async () => {
  clearIndex()
  await rm(root, { recursive: true, force: true })
})

it("keeps stable index order on ties at the Quick Open cutoff", async () => {
  const names = Array.from({ length: 90 }, (_, i) => `File${100 + i}.ts`)
  await Promise.all([...names, "file.ts", "aFile.ts"].map(name => writeFile(join(root, name), "")))
  const files = await ensureIndex(root)
  const tied = files.filter(f => f.rel.startsWith("File")).map(f => f.rel)
  expect(findFile(" FiLE ").map(f => f.rel)).toEqual(["file.ts", ...tied.slice(0, 49)])
  expect(findFile(" ").map(f => f.rel)).toEqual(files.slice(0, 50).map(f => f.rel))
})

it("drops in-flight hits after switching workspace or shortening a query", async () => {
  await writeFile(join(root, "one.ts"), "needle")
  await ensureIndex(root)
  const first = findInFiles("needle")
  expect(await findInFiles("n")).toEqual([])
  expect(await first).toEqual([])
  const second = findInFiles("needle")
  clearIndex()
  expect(await second).toEqual([])
})

it("enforces the byte cap even when a file grows after indexing", async () => {
  const file = join(root, "large.ts")
  await writeFile(file, "needle")
  await ensureIndex(root)
  await writeFile(file, "needle".padEnd(256 * 1024 + 1, " "))
  expect(await findInFiles("needle")).toEqual([])
  await writeFile(file, "needle".padEnd(256 * 1024, " "))
  expect(await findInFiles("needle")).toHaveLength(1)
})

it("preserves file order, CRLF, UTF-16 offsets and one hit per line up to 200", async () => {
  await Promise.all(Array.from({ length: 17 }, (_, i) =>
    writeFile(join(root, `${i}.ts`), `\r\n${"🌲тест тест\r\n".repeat(13)}`)))
  const files = await ensureIndex(root)
  const hits = await findInFiles("тест")
  expect(hits).toHaveLength(200)
  for (const [i, hit] of hits.entries()) {
    expect(hit).toMatchObject({ rel: files[Math.floor(i / 13)]?.rel, line: i % 13 + 2,
      snippet: "🌲тест тест", matchStart: 2, matchEnd: 6 })
  }
})

it("keeps the full emoji at both snippet boundaries", async () => {
  const content = ["🌳", "a".repeat(39), "needle", "b".repeat(79), "🌲"].join("")
  await writeFile(join(root, "one.ts"), content)
  await ensureIndex(root)
  const hits = await findInFiles("needle")
  expect(hits).toMatchObject([{ snippet: content, matchStart: 41, matchEnd: 47 }])
})

it("preserves UTF-8 replacement matches in malformed text", async () => {
  await writeFile(join(root, "one.ts"), Buffer.from([0xff, 0x61, 0x62]))
  await ensureIndex(root)
  expect(await findInFiles("�a")).toMatchObject([{ snippet: "�ab", matchStart: 0, matchEnd: 2 }])
})

it("matches late in a large file and never scans leftover bytes after a shorter read", async () => {
  const payload = "кадр🌿\r\n".repeat(14000)
  const path = join(root, "a.ts")
  await writeFile(path, `${payload}конец тест`)
  await Promise.all(Array.from({ length: 8 }, (_, i) => writeFile(join(root, `${"z".repeat(i + 1)}.ts`), "short")))
  await ensureIndex(root)
  expect(await findInFiles("конец")).toMatchObject([{ rel: "a.ts", line: 14001, snippet: "конец тест" }])
  await writeFile(path, "short")
  expect(await findInFiles("конец")).toEqual([])
})

it("distinguishes complete misses from oversized, unreadable and capped searches", async () => {
  const file = join(root, "one.ts")
  await writeFile(file, "needle")
  await ensureIndex(root)
  expect(await textSearch("missing")).toMatchObject({ hits: [], skipped: 0, limit: "none", indexed: true })
  await writeFile(file, "needle\n".repeat(201))
  expect(await textSearch("needle")).toMatchObject({ limit: "hits" })
  await writeFile(file, "needle".padEnd(256 * 1024 + 1, " "))
  expect(await textSearch("needle")).toMatchObject({ hits: [], skipped: 1 })
  await rm(file)
  expect(await textSearch("needle")).toMatchObject({ hits: [], skipped: 1 })
  clearIndex()
  expect(await textSearch("missing")).toMatchObject({ indexed: false })
})

it("announces the walk that an incomplete result was waiting for, even on cache refresh", async () => {
  await writeFile(join(root, "one.ts"), "needle")
  const ready: number[] = []
  setWalkListener(id => { ready.push(id) })
  try {
    for (const n of [1, 2]) {
      clearIndex()
      const loading = ensureIndex(root)
      const partial = await textSearch("needle")
      expect(partial.indexed).toBe(false)
      expect(partial.pending).toBeTypeOf("number")
      await loading
      await vi.waitFor(() => { expect(ready).toHaveLength(n) })
      expect(ready.at(-1)).toBe(partial.pending)
      const final = await textSearch("needle", partial.pending)
      expect(final.indexed).toBe(true)
      expect(final.hits).toHaveLength(1)
      expect(final.pending).toBeUndefined()
    }
    clearIndex()
    expect((await textSearch("needle", ready[1])).limit).toBe("cancelled")
  } finally {
    setWalkListener(undefined)
  }
})
