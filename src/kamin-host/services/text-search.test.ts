import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { WarmSearchOptions, WarmSearchResult } from "../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search-protocol"
import { findInFiles } from "./text-search.js"
import { setWorkspaceFolderMirror } from "./workspace.js"

const program = vi.hoisted(() => ({ run: vi.fn() }))
const real = process.env.KAMIN_SEARCH_PATH
vi.mock("../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search", async (original) =>
  process.env.KAMIN_SEARCH_PATH ? await original() : { warmSearch: () => program })

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kamin-text-"))
  setWorkspaceFolderMirror(root)
  program.run.mockReset()
})
afterEach(async () => {
  setWorkspaceFolderMirror(null)
  await rm(root, { recursive: true, force: true })
})

const answer = (rows: object[], rest: Partial<WarmSearchResult> = {}): WarmSearchResult => ({
  stdout: Buffer.from(rows.map(row => `${JSON.stringify(row)}\n`).join("")), stderr: "", code: rows.length ? 0 : 1, truncated: false, timedOut: false, ...rest,
})

it.runIf(!real)("asks for the literal text in every file but the skipped ones, and gives places in the open folder", async () => {
  program.run.mockResolvedValue(answer([{ path: join(root, "a", "b.ts"), line: 3, start: 1, end: 5, text: "xf(a)y" }]))
  expect(await findInFiles("f(a)")).toEqual({ skipped: 0, limit: "none", hits: [
    { rel: "a/b.ts", abs: join(root, "a", "b.ts"), line: 3, matchStart: 1, matchEnd: 5, snippet: "xf(a)y" },
  ] })
  const [args, options] = program.run.mock.calls[0] as [string[], WarmSearchOptions]
  expect(args.slice(-4)).toEqual(["-e", "f\\(a\\)", "--", root])
  expect(args.join(" ")).toContain("--glob !node_modules")
  expect(args.join(" ")).toContain("--glob !*.lock")
  expect(options).toMatchObject({ cwd: root, maxRecords: 200, snippet: [40, 80] })
})

it.runIf(!real)("says when more was found, when the time ran out and what could not be read", async () => {
  const row = { path: join(root, "a.ts"), line: 1, start: 0, end: 2, text: "ab" }
  program.run.mockResolvedValueOnce(answer([row], { truncated: true }))
  expect(await findInFiles("ab")).toMatchObject({ limit: "hits" })
  program.run.mockResolvedValueOnce(answer([row], { code: 2, timedOut: true, stderr: "a: denied\nb: denied\n" }))
  expect(await findInFiles("ab")).toMatchObject({ limit: "time", skipped: 2, hits: [{ rel: "a.ts" }] })
  program.run.mockResolvedValueOnce(null)
  await expect(findInFiles("ab")).rejects.toThrow("not available")
})

it.runIf(!real)("a new search and another folder end the one before", async () => {
  let finish = (_: WarmSearchResult): void => undefined
  program.run.mockReturnValueOnce(new Promise<WarmSearchResult>((resolve) => { finish = resolve })).mockResolvedValue(answer([]))
  const first = findInFiles("ab")
  const { signal } = (program.run.mock.calls[0] as [string[], WarmSearchOptions])[1]
  expect(await findInFiles("a")).toMatchObject({ hits: [], limit: "none" })
  expect(signal?.aborted).toBe(true)
  finish(answer([]))
  expect(await first).toMatchObject({ limit: "cancelled" })
  const second = findInFiles("ab")
  setWorkspaceFolderMirror(null)
  expect(await second).toMatchObject({ limit: "cancelled" })
})

// KAMIN_SEARCH_PATH=target/debug/kamin-search.exe
it.runIf(real)("finds text past the first 5000 files, in a large file and in any case", async () => {
  const { disposeWarmSearch } = await import("../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search")
  for (let at = 0; at < 6000; at += 500)
    await Promise.all(Array.from({ length: 500 }, (_, i) => writeFile(join(root, `f${String(at + i).padStart(5, "0")}.ts`), "text")))
  await writeFile(join(root, "last.ts"), "Needle (1)")
  await writeFile(join(root, "large.ts"), `${"x".repeat(300_000)}\r\nneedle (1)\r\n`)
  await writeFile(join(root, "package.lock"), "needle (1)")
  try {
    expect(await findInFiles("needle (1)")).toMatchObject({ limit: "none", skipped: 0, hits: [
      { rel: "large.ts", line: 2, matchStart: 0, matchEnd: 10, snippet: "needle (1)" }, { rel: "last.ts", line: 1 },
    ] })
  } finally { disposeWarmSearch() }
})