// The list of files: what is asked of the search program, and with
// KAMIN_SEARCH_PATH=target/debug/kamin-search.exe what the real one answers.
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { beforeEach, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { projectFiles, projectListing } from "./project-files.js"

const program = vi.hoisted(() => ({ run: vi.fn() }))
const real = process.env.KAMIN_SEARCH_PATH
vi.mock("../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search", async (original) =>
  process.env.KAMIN_SEARCH_PATH ? await original() : { warmSearch: () => program })

const tmp = testDirectories()
let root: string
beforeEach(() => {
  root = tmp()
  program.run.mockReset()
})

it.runIf(!real)("gives relative paths and says when the program is missing", async () => {
  program.run.mockResolvedValueOnce({ stdout: Buffer.from([join(root, "a", "б в.ts"), join(root, "c.ts"), ""].join("\0")) })
  expect(await projectFiles(root, true)).toEqual(["a/б в.ts", "c.ts"])
  const [args] = program.run.mock.calls[0] as [string[]]
  expect(args).toEqual(expect.arrayContaining(["--files", "--null", "--hidden", "--no-ignore"]))
  expect(args.slice(-2)).toEqual(["--", root])
  expect(args).not.toContain("--max-depth")
  program.run.mockResolvedValueOnce({ stdout: Buffer.alloc(0) })
  expect(await projectFiles(root, false)).toEqual([])
  expect((program.run.mock.calls[1] as [string[]])[0]).not.toContain("--no-ignore")
  program.run.mockResolvedValueOnce(null)
  await expect(projectFiles(root, false)).rejects.toThrow("not available")
})

it.runIf(!real)("tells a listing that ran out of time or room from a whole one", async () => {
  const stdout = Buffer.from(`${join(root, "a.ts")}\0`)
  for (const cut of [{ timedOut: true }, { truncated: true }]) {
    program.run.mockResolvedValueOnce({ stdout, ...cut })
    expect(await projectListing(root, false)).toEqual({ files: ["a.ts"], complete: false })
  }
  program.run.mockResolvedValueOnce({ stdout })
  expect(await projectListing(root, false)).toEqual({ files: ["a.ts"], complete: true })
  program.run.mockResolvedValueOnce({ stdout: Buffer.alloc(0), timedOut: true })
  await expect(projectFiles(root, true)).rejects.toThrow("in time")
})

it.runIf(!real)("lists a home folder a few levels deep and without its system folders", async () => {
  program.run.mockResolvedValueOnce({ stdout: Buffer.alloc(0) })
  await projectFiles("C:\\Users\\Example", false)
  expect((program.run.mock.calls[0] as [string[]])[0].join(" ")).toMatch(/--max-depth 5 .*--iglob !appdata/)
})

it.runIf(real)("lists what git keeps for Quick Open and everything for extensions", async () => {
  const { disposeWarmSearch } = await import("../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search")
  mkdirSync(join(root, ".git"))
  for (const rel of [".gitignore", "z.ts", "a/б в.ts", "a/.env", "gen/out.txt", "node_modules/m/i.js", "a/build/b.o", "Cargo.lock"]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), rel === ".gitignore" ? "gen\n.env\n" : "")
  }
  try {
    expect(await projectFiles(root, false)).toEqual([".gitignore", "a/б в.ts", "z.ts"])
    expect(await projectFiles(root, true)).toEqual([".gitignore", "a/.env", "a/б в.ts", "gen/out.txt", "z.ts"])
  } finally { disposeWarmSearch() }
})
