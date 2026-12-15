import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { __testing, applyFsEventBatch, clearIndex, ensureIndex, getIndex, initIndexCacheDir } from "./file-index.js"

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kamin-index-root-"))
  initIndexCacheDir(root)
  await writeFile(join(root, "same.ts"), "original")
})
afterEach(async () => {
  clearIndex()
  await rm(root, { recursive: true, force: true })
})

it("keeps a moved directory relative to the workspace and avoids basename collisions", async () => {
  await ensureIndex(root)
  const dir = join(root, "sub")
  await mkdir(dir)
  await writeFile(join(dir, "same.ts"), "nested")
  await applyFsEventBatch([{ kind: "addDir", path: dir }])
  expect(getIndex().map(f => f.rel).sort()).toEqual(["same.ts", "sub/same.ts"])
  expect(getIndex().find(f => f.rel === "same.ts")?.size).toBe(8)
  await applyFsEventBatch([{ kind: "unlinkDir", path: dir }])
  expect(getIndex().map(f => f.abs)).toEqual([join(root, "same.ts")])
})

it("does not publish a late walk after closing a project", async () => {
  const pending = ensureIndex(root)
  clearIndex()
  await pending
  expect(getIndex()).toEqual([])
})

it("drops old paths immediately and shares an in-flight switch to another workspace", async () => {
  await ensureIndex(root)
  const dir = join(root, "second")
  await mkdir(dir)
  await writeFile(join(dir, "next.ts"), "next")
  const a = ensureIndex(dir)
  const b = ensureIndex(dir)
  const previous = getIndex().map(f => f.rel)
  const results = await Promise.all([a, b])
  expect(previous).toEqual([])
  for (const list of results) expect(list.map(f => f.rel)).toEqual(["next.ts"])
})

it("keeps a later recreation under a deleted parent and skips ignored files", async () => {
  await ensureIndex(root)
  const dir = join(root, "sub")
  const path = join(dir, "keep.ts")
  await mkdir(dir)
  await writeFile(path, "keep")
  const log = join(root, "trace.log")
  await writeFile(log, "ignored")
  await applyFsEventBatch([
    { kind: "addDir", path: dir },
    { kind: "unlinkDir", path: dir },
    { kind: "add", path },
    { kind: "change", path: log },
  ])
  expect(getIndex().map(f => f.rel).sort()).toEqual(["same.ts", "sub/keep.ts"])
})

it("ignores a whole generated directory on a move, even without individual file events", async () => {
  await ensureIndex(root)
  const dir = join(root, "coverage")
  await mkdir(dir)
  await writeFile(join(dir, "report.html"), "generated")
  await applyFsEventBatch([{ kind: "addDir", path: dir }])
  expect(getIndex().map(f => f.rel)).toEqual(["same.ts"])
})

it("applies a change queued during the background refresh after the snapshot", async () => {
  await ensureIndex(root)
  clearIndex()
  await ensureIndex(root)
  await applyFsEventBatch([{ kind: "unlink", path: join(root, "same.ts") }])
  expect(getIndex()).toEqual([])
})

it("drops queued old-root events even when the new workspace is their parent", async () => {
  const dir = join(root, "nested")
  await mkdir(dir)
  await writeFile(join(dir, "live.ts"), "live")
  await ensureIndex(dir)
  const pending = applyFsEventBatch([{ kind: "unlinkDir", path: dir }])
  await ensureIndex(root)
  await pending
  expect(getIndex().map(f => f.rel).sort()).toEqual(["nested/live.ts", "same.ts"])
})

it("updates an existing row just once when an edit races cached startup", async () => {
  await ensureIndex(root)
  clearIndex()
  const path = join(root, "same.ts")
  await writeFile(path, "different")
  const startup = ensureIndex(root)
  const edit = applyFsEventBatch([{ kind: "change", path }])
  await Promise.all([startup, edit])
  expect(getIndex().map(f => f.size)).toEqual([9])
})

it("rebuilds a truncated snapshot before serving any partial results", async () => {
  await ensureIndex(root)
  clearIndex()
  const path = join(__testing.cacheDirFor(root), __testing.CACHE_FILE)
  await writeFile(path, `v3\t${root}\t2\nstale.ts\t1\t1\n`)
  const result = await ensureIndex(root)
  expect(result.map(f => f.rel)).toEqual(["same.ts"])
  expect(await __testing.loadCache(root)).toEqual(result)
})
