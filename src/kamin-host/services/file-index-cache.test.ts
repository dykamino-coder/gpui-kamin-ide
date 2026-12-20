// The index cache moved from JSON to tab-separated lines: on a real 248 660-file
// root JSON was 71.8MB / 521ms, the lines are 28.8MB / 180ms. `abs` is no longer
// stored — it is `root + rel` — so a load must reconstruct it, and a subtly wrong
// reconstruction would silently hand out paths that resolve nowhere.
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it, expect, afterAll } from "vitest"
import { initIndexCacheDir, __testing } from "./file-index.js"

const dirs: string[] = []
async function freshCacheRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kamin-idx-"))
  dirs.push(dir)
  initIndexCacheDir(dir)
  return dir
}
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})

const ROOT = join(tmpdir(), "some-project")
const FILES = [
  { rel: "src/main.ts", abs: join(ROOT, "src/main.ts"), size: 120, mtimeMs: 1_700_000_000_000 },
  { rel: "docs/a b/c.md", abs: join(ROOT, "docs/a b/c.md"), size: 0, mtimeMs: 1 },
  // Non-ASCII really occurs in this index — the real one holds Cyrillic names.
  { rel: "прочее/файл.rar", abs: join(ROOT, "прочее/файл.rar"), size: 3_045_178_367, mtimeMs: 42 },
]

describe("file index cache", () => {
  it("round-trips entries, rebuilding abs from root + rel", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    const loaded = await __testing.loadCache(ROOT)
    expect(loaded).toEqual(FILES)
  })

  it("keeps sizes past 2GB intact", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    const loaded = await __testing.loadCache(ROOT)
    expect(loaded?.find((f) => f.rel === "прочее/файл.rar")?.size).toBe(3_045_178_367)
  })

  it("refuses a cache written for a DIFFERENT root", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    const path = join(__testing.cacheDirFor(ROOT), __testing.CACHE_FILE)
    const raw = await readFile(path, "utf8")
    await writeFile(path, raw.replace(ROOT, join(tmpdir(), "other-project")))
    expect(await __testing.loadCache(ROOT)).toBeNull()
  })

  it("returns null instead of throwing when there is no cache", async () => {
    await freshCacheRoot()
    expect(await __testing.loadCache(ROOT)).toBeNull()
  })

  it("writes the compact line form, not JSON", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    const written = await readFile(join(__testing.cacheDirFor(ROOT), __testing.CACHE_FILE), "utf8")
    expect(written.startsWith("v3\t")).toBe(true)
    expect(written.endsWith("\n")).toBe(true)
    expect(written).not.toContain("{")
    // One header line + one line per entry, and no `abs` duplicated into it.
    expect(written.trimEnd().split("\n")).toHaveLength(FILES.length + 1)
    expect(written).not.toContain(`${ROOT}\\src`)
  })

  it("rejects malformed rows and paths outside the workspace as a whole", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    const path = join(__testing.cacheDirFor(ROOT), __testing.CACHE_FILE)
    const raw = await readFile(path, "utf8")
    for (const rel of ["../outside", "/outside", "src/../other", "src//nested", "./file", "x\0y", ""]) {
      await writeFile(path, raw.replace("src/main.ts", rel))
      expect(await __testing.loadCache(ROOT), rel).toBeNull()
    }
    for (const size of ["NaN", "Infinity", "-1", "1.25", "", " ", "0x20", "8\t2"]) {
      await writeFile(path, raw.replace("\t120\t", `\t${size}\t`))
      expect(await __testing.loadCache(ROOT), size).toBeNull()
    }
    await writeFile(path, raw.replace("1700000000000", "Infinity"))
    expect(await __testing.loadCache(ROOT)).toBeNull()
  })

  it("rejects partial snapshots including truncation at a complete row", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    const path = join(__testing.cacheDirFor(ROOT), __testing.CACHE_FILE)
    const raw = await readFile(path, "utf8")
    for (const end of [raw.lastIndexOf("прочее"), raw.length - 1]) {
      await writeFile(path, raw.slice(0, end))
      expect(await __testing.loadCache(ROOT)).toBeNull()
    }
  })

  it("preserves escaped names, unicode and fractional timestamps across chunks", async () => {
    await freshCacheRoot()
    const rows = Array.from({ length: 5200 }, (_, i) => {
      const rel = `${"папка/🌲".padEnd(80, "a") + String(i)}\t%\n\r%09`
      return { rel, abs: join(ROOT, rel), size: i, mtimeMs: -0.25 }
    })
    await __testing.saveCache(ROOT, rows)
    const loaded = await __testing.loadCache(ROOT)
    expect(loaded).toHaveLength(rows.length)
    expect(loaded?.every((f, i) => f.abs === rows[i]?.abs && f.rel === rows[i].rel && f.mtimeMs === -0.25)).toBe(true)
  })

  it("keeps the previous snapshot when a save is superseded", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    let calls = 0
    await __testing.saveCache(ROOT, [], () => ++calls === 1)
    expect(await __testing.loadCache(ROOT)).toEqual(FILES)
    expect(await readdir(__testing.cacheDirFor(ROOT))).toEqual([__testing.CACHE_FILE])
  })

  it("rejects invalid UTF-8 and old snapshots without a count", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, FILES)
    const path = join(__testing.cacheDirFor(ROOT), __testing.CACHE_FILE)
    const raw = await readFile(path)
    raw[raw.indexOf("main.ts")] = 0xff
    await writeFile(path, raw)
    expect(await __testing.loadCache(ROOT)).toBeNull()
    await writeFile(path, `${["v2", ROOT].join("\t")}\nsrc/main.ts\t20\t1`)
    expect(await __testing.loadCache(ROOT)).toBeNull()
  })

  it("accepts an empty index and stops reading on a workspace switch", async () => {
    await freshCacheRoot()
    await __testing.saveCache(ROOT, [])
    expect(await __testing.loadCache(ROOT)).toEqual([])
    expect(await __testing.loadCache(ROOT, () => false)).toBeNull()
  })
})
