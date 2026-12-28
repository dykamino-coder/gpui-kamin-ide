// The file queries of extensions, answered beside the index.
import { describe, expect, it } from "vitest"
import { containedPatterns, findFiles } from "./find-files.js"

const files = ["src/a.ts", "src/b.TS", "src/gen/c.ts", ".vscode/settings.json", "Cargo.toml", "docs/читай.md"]
  .map((rel) => ({ rel, abs: `/w/${rel}` }))

describe("findFiles", () => {
  it("returns absolute paths in the order of the index", async () => {
    expect(await findFiles(files, { include: "**/*.ts" }, false)).toEqual(["/w/src/a.ts", "/w/src/gen/c.ts"])
    expect(await findFiles(files, { include: "**/*.ts" }, true)).toHaveLength(3)
    expect(await findFiles(files, { include: "**/*.md" })).toEqual(["/w/docs/читай.md"])
  })

  it("leaves out the excluded ones, sees dot folders and stops at the limit", async () => {
    expect(await findFiles(files, { include: "**/*.ts", exclude: "**/gen/**" }, false)).toEqual(["/w/src/a.ts"])
    expect(await findFiles(files, { include: "**/*.json" })).toEqual(["/w/.vscode/settings.json"])
    expect(await findFiles(files, { include: "**/*", max: 2 })).toEqual(["/w/src/a.ts", "/w/src/b.TS"])
    expect(await findFiles(files, { include: "**/*", exclude: null, max: 0 })).toHaveLength(files.length)
  })

  it("lets the rest of the host work during a query over a large project", async () => {
    const many = Array.from({ length: 200_000 }, (_, i) => ({ rel: `packages/p${i % 500}/src/deep/file${i}.ts`, abs: `/w/${i}` }))
    let turns = 0
    const beat = setInterval(() => {
      turns += 1
    }, 1)
    const found = await findFiles(many, { include: "**/file199999.ts", exclude: "**/generated/**" })
    clearInterval(beat)
    expect(found).toEqual(["/w/199999"])
    // One uninterrupted pass gives the timer no turn at all.
    expect(turns).toBeGreaterThan(3)
  }, 30_000)
})

describe("containedPatterns", () => {
  it("answers which globs, files and folders the project has", async () => {
    const asked = ["**/*.ts", ".vscode", "Cargo.toml", "Cargo", "**/*.go", "src/gen/c.ts"]
    expect((await containedPatterns(files, asked)).sort()).toEqual(["**/*.ts", ".vscode", "Cargo.toml", "src/gen/c.ts"].sort())
    expect(await containedPatterns(files, [])).toEqual([])
    expect(await containedPatterns([], asked)).toEqual([])
  })
})
