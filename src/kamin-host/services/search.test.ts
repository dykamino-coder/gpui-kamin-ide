import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { clearIndex, ensureIndex, initIndexCacheDir } from "./file-index.js"
import { findFile } from "./search.js"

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
