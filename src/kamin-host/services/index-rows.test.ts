// A change of the index keeps the order of the files, and costs what the change costs.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { applyFsEventBatch, clearIndex, ensureIndex, getIndex, initIndexCacheDir } from "./file-index.js"
import { IndexRows } from "./index-rows.js"
import type { IndexEvent } from "./watch-batch.js"

const START = ["a.ts", "b.ts", "one/a.ts", "one/b.ts", "one/deep/a.ts", "two/a.ts", "two/deep/er/a.ts"]
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kamin-index-rows-"))
  initIndexCacheDir(root)
  for (const rel of START) {
    await mkdir(join(root, rel, ".."), { recursive: true })
    await writeFile(join(root, rel), "x")
  }
  await ensureIndex(root)
})
afterEach(async () => {
  vi.restoreAllMocks()
  clearIndex()
  await rm(root, { recursive: true, force: true })
})

const lost = (rel: string): IndexEvent[] => {
  const path = join(root, rel)
  return [{ path, kind: "unlink" }, { path, kind: "unlinkDir" }]
}
const found = (rel: string, size = 1): IndexEvent =>
  ({ path: join(root, rel), kind: "add", file: { size, mtimeMs: 1 } })
const listed = (): string[] => getIndex().map(f => `${f.rel} ${String(f.size)}`)

/** What a batch leaves, worked out over the whole list. */
function expected(rows: readonly string[], batch: readonly [string, number][]): string[] {
  const last = new Map(batch.map(([rel, size], order) => [rel, { size, order }]))
  const gone = (rel: string, since = -1): boolean =>
    batch.some(([dir, size], order) => !size && order > since && rel.startsWith(`${dir}/`))
  const left = rows.filter(row => {
    const rel = row.split(" ")[0] ?? ""
    return last.get(rel)?.size !== 0 && !gone(rel)
  })
  for (const [rel, { size, order }] of last) {
    if (!size || gone(rel, order)) continue
    const at = left.findIndex(row => row.startsWith(`${rel} `))
    if (at < 0) left.push(`${rel} ${String(size)}`)
    else left[at] = `${rel} ${String(size)}`
  }
  return left
}

it("keeps the order through any batches of files and folders", async () => {
  let seed = 7
  const pick = (below: number): number => {
    seed = (seed * 48271) % 2147483647
    return seed % below
  }
  // A path can be a file now and a folder later, as when an event was lost.
  const paths = [...START, "one", "two", "two/deep", "c.ts", "three/a.ts", "three", "one/deep/a.ts/x.ts", "unknown.tmp"]
  let rows = listed()
  for (let round = 0; round < 400; round++) {
    const batch = Array.from({ length: 1 + pick(5) }, (): [string, number] =>
      [paths[pick(paths.length)] ?? "", pick(2) ? 1 + pick(9) : 0])
    rows = expected(rows, batch)
    await applyFsEventBatch(batch.flatMap(([rel, size]) => size ? [found(rel, size)] : lost(rel)))
    expect(listed(), JSON.stringify(batch)).toEqual(rows)
  }
})

it("does not go through the files for a renamed file, nor for one it never had", async () => {
  const all = vi.spyOn(IndexRows.prototype, "all")
  await applyFsEventBatch([...lost("one/a.ts"), found("one/c.ts"), ...lost("build.tmp")])
  expect(all).not.toHaveBeenCalled()
  expect(listed().filter(row => row.startsWith("one/"))).toEqual(["one/b.ts 1", "one/deep/a.ts 1", "one/c.ts 1"])
})

it("shows a new file in a list a search is going through, and keeps a lost one there", async () => {
  const before = getIndex()
  await applyFsEventBatch([found("new.ts"), found("a.ts", 5)])
  expect(getIndex()).toBe(before)
  expect(before.find(f => f.rel === "a.ts")?.size).toBe(5)
  await applyFsEventBatch(lost("new.ts"))
  expect(before.at(-1)?.rel).toBe("new.ts")
  expect(listed()).not.toContain("new.ts 1")
})
