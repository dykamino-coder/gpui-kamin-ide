import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { testDirectories } from "../test-directories.js"
import { readThemeFile } from "./theme.js"

const tmp = testDirectories()

describe("readThemeFile", () => {
  it("puts a theme over the one it includes", async () => {
    const dir = tmp()
    writeFileSync(join(dir, "base.json"), `{
      // comments and trailing commas are allowed
      "type": "light",
      "colors": { "editor.background": "#ffffff", "editor.foreground": "#111111", "focusBorder": "#0000ff", },
      "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#008000" } }],
    }`)
    writeFileSync(join(dir, "own.json"), JSON.stringify({
      include: "./base.json",
      colors: { "editor.background": "#fafafa", focusBorder: "default" },
      tokenColors: [{ scope: "string", settings: { foreground: "#aa0000" } }],
    }))
    expect(await readThemeFile(join(dir, "own.json"))).toEqual({
      type: "light",
      colors: { "editor.background": "#fafafa", "editor.foreground": "#111111" },
      tokenColors: [
        { scope: "comment", settings: { foreground: "#008000" } },
        { scope: "string", settings: { foreground: "#aa0000" } },
      ],
    })
  })

  it("stops on themes that include each other", async () => {
    const dir = tmp()
    writeFileSync(join(dir, "a.json"), JSON.stringify({ include: "b.json", colors: { foreground: "#aaaaaa" } }))
    writeFileSync(join(dir, "b.json"), JSON.stringify({ include: "a.json", colors: { foreground: "#bbbbbb" } }))
    expect((await readThemeFile(join(dir, "a.json"))).colors).toEqual({ foreground: "#aaaaaa" })
  })
})