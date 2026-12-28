// The file queries of extensions, answered beside the list of files.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { containedPatterns, findFiles, matchFiles } from "./find-files.js"

const { projectFiles } = vi.hoisted(() => ({ projectFiles: vi.fn() }))
vi.mock("./project-files.js", () => ({ projectFiles }))

const files = ["src/a.ts", "src/b.TS", "src/gen/c.ts", ".vscode/settings.json", "Cargo.toml", "docs/читай.md"]
beforeEach(() => { projectFiles.mockReset().mockResolvedValue(files) })

describe("findFiles", () => {
  it("returns absolute paths in the order of the list, ignored files among them", async () => {
    expect(await findFiles("/w", { include: "**/*.md" })).toEqual([join("/w", "docs/читай.md")])
    expect(projectFiles).toHaveBeenCalledExactlyOnceWith("/w", true)
    expect(await findFiles(null, { include: "**" })).toEqual([])
    expect(await matchFiles(files, { include: "**/*.ts" }, false)).toEqual(["src/a.ts", "src/gen/c.ts"])
    expect(await matchFiles(files, { include: "**/*.ts" }, true)).toHaveLength(3)
  })

  it("leaves out the excluded ones, sees dot folders and stops at the limit", async () => {
    expect(await matchFiles(files, { include: "**/*.ts", exclude: "**/gen/**" }, false)).toEqual(["src/a.ts"])
    expect(await matchFiles(files, { include: "**/*.json" })).toEqual([".vscode/settings.json"])
    expect(await matchFiles(files, { include: "**/*", max: 2 })).toEqual(["src/a.ts", "src/b.TS"])
    expect(await matchFiles(files, { include: "**/*", exclude: null, max: 0 })).toHaveLength(files.length)
  })

  it("lets the rest of the host work during a query over a large project", async () => {
    const many = Array.from({ length: 200_000 }, (_, i) => `packages/p${i % 500}/src/deep/file${i}.ts`)
    let turns = 0
    const beat = setInterval(() => {
      turns += 1
    }, 1)
    const found = await matchFiles(many, { include: "**/file199999.ts", exclude: "**/generated/**" })
    clearInterval(beat)
    expect(found).toEqual(["packages/p499/src/deep/file199999.ts"])
    // One uninterrupted pass gives the timer no turn at all.
    expect(turns).toBeGreaterThan(3)
  }, 30_000)
})

describe("containedPatterns", () => {
  const tmp = testDirectories()

  it("looks a path up on the disk and lists the files only for a glob", async () => {
    const root = tmp()
    mkdirSync(join(root, ".git", "hooks"), { recursive: true })
    writeFileSync(join(root, "Cargo.toml"), "")
    expect(await containedPatterns(root, ["Cargo.toml", ".git", ".git/hooks", "Cargo", "src/gen/c.ts"]))
      .toEqual(["Cargo.toml", ".git", ".git/hooks"])
    expect(projectFiles).not.toHaveBeenCalled()
    expect(await containedPatterns(root, ["**/*.ts", "Cargo.toml", "**/*.go", "*/gen/c.ts"])).toEqual(["Cargo.toml", "**/*.ts", "*/gen/c.ts"])
    expect(projectFiles).toHaveBeenCalledExactlyOnceWith(root, true)
    expect(await containedPatterns(root, [])).toEqual([])
    expect(await containedPatterns(null, ["Cargo.toml"])).toEqual([])
  })
})
