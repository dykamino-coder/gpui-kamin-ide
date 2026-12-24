import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { testDirectories } from "../test-directories.js"
import { installVsixArchive } from "./vsix.js"

const tmp = testDirectories()
const TAR = process.platform === "win32" ? `${process.env.SystemRoot}\\System32\\tar.exe` : "tar"

function archive(root: string, name: string, files: Record<string, string>): string {
  const source = join(root, `src-${name}`)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(source, path, ".."), { recursive: true })
    writeFileSync(join(source, path), text)
  }
  const file = join(root, name)
  execFileSync(TAR, ["-cf", file, "-C", source, ...readdirSync(source)])
  return file
}

const extension = (version: string) => ({
  "extension/package.json": JSON.stringify({ publisher: "acme", name: "hello", version }),
})

describe("installVsixArchive", () => {
  it("replaces the installed version and leaves nothing else behind", async () => {
    const root = tmp()
    const into = join(root, "extensions")
    await installVsixArchive(archive(root, "one.vsix", { ...extension("1.0.0"), "extension/old.js": "" }), into)
    const { dir, id } = await installVsixArchive(archive(root, "two.vsix", extension("2.0.0")), into)
    expect(id).toBe("acme.hello")
    expect(readFileSync(join(dir, "package.json"), "utf8")).toContain("2.0.0")
    expect(existsSync(join(dir, "old.js"))).toBe(false)
    expect(readdirSync(into)).toEqual(["acme.hello"])
  })

  it("says why a file was refused and keeps the installed version", async () => {
    const root = tmp()
    const into = join(root, "extensions")
    await installVsixArchive(archive(root, "one.vsix", extension("1.0.0")), into)
    const junk = join(root, "junk.vsix")
    writeFileSync(junk, "not an archive, only text")
    await expect(installVsixArchive(junk, into)).rejects.toThrow("the file is not a VSIX archive")
    await expect(installVsixArchive(archive(root, "other.vsix", { "docs/a.txt": "a" }), into))
      .rejects.toThrow("the archive holds no extension")
    expect(readdirSync(into)).toEqual(["acme.hello"])
  })
})