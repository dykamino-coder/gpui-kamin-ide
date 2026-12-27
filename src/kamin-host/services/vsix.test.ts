import { execFileSync } from "node:child_process"
import type * as nodeFs from "node:fs"
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import type * as nodePromises from "node:fs/promises"
import { rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { installVsixArchive } from "./vsix.js"

vi.mock("node:fs", async original => {
  const fs = await original<typeof nodeFs>()
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})
const nativeSync = await vi.importActual<{ renameSync: typeof renameSync }>("node:fs")
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof nodePromises>()
  return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) }
})
const native = await vi.importActual<{ rename: typeof rename }>("node:fs/promises")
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

  it.each([false, true])("keeps the installed tree after publication and rollback fail (cleanup locked=%s)", async locked => {
    const root = tmp()
    const into = join(root, "extensions")
    const { dir } = await installVsixArchive(archive(root, "one.vsix", extension("1.0.0")), into)
    const next = archive(root, "two.vsix", extension("2.0.0"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    if (locked) vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error("cleanup locked"), { code: "EPERM" }))
    let saved = ""
    let denied = 0
    const check = (src: unknown, dst: unknown) => {
      if (src === dir) saved = String(dst)
      if (dst !== dir) return
      denied++
      throw Object.assign(new Error("occupied"), { code: "ENOTEMPTY" })
    }
    vi.mocked(renameSync).mockImplementation((src, dst) => {
      check(src, dst)
      nativeSync.renameSync(src, dst)
    })
    vi.mocked(rename).mockImplementation(async (src, dst) => {
      check(src, dst)
      await native.rename(src, dst)
    })
    try {
      const install = installVsixArchive(next, into)
      await expect(install).rejects.toThrow()
      expect(denied).toBe(2)
      expect(saved).not.toBe("")
      expect(readFileSync(join(saved, "package.json"), "utf8")).toContain("1.0.0")
      expect(existsSync(next)).toBe(true)
      await expect(install).rejects.toMatchObject({ code: "ROLLBACK_FAILED" })
      await expect(install).rejects.toThrow(saved)
      if (locked) expect(warn).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
      vi.mocked(rm).mockReset()
      vi.mocked(renameSync).mockReset()
      vi.mocked(rename).mockReset()
    }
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