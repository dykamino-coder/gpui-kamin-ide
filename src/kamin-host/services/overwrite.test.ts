//! Inject native failures at publication and rollback, preserving unrelated files.
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { link, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { movePath, writeBytes } from "./file-io.js"

vi.mock("node:fs/promises", { spy: true })
const native = await vi.importActual<{ rename: typeof rename }>("node:fs/promises")
const tmp = testDirectories()
afterEach(() => { vi.mocked(link).mockReset(); vi.mocked(rename).mockReset(); vi.mocked(rm).mockReset() })

it.each(["ENOTSUP", "EOPNOTSUPP", "ENOSYS"])("creates exclusively without hard links on %s", async code => {
  const dir = tmp()
  const path = join(dir, "target")
  vi.mocked(link).mockRejectedValue(Object.assign(new Error(code), { code }))
  await writeBytes(path, Buffer.from("first"), false)
  await expect(writeBytes(path, Buffer.from("second"), false)).rejects.toMatchObject({ code: "EEXIST" })
  expect(readFileSync(path, "utf8")).toBe("first")
  expect(readdirSync(dir)).toEqual(["target"])
})

function folders() {
  const dir = tmp()
  const src = join(dir, "src")
  const dst = join(dir, "dst")
  for (const path of [src, dst]) {
    mkdirSync(path)
    writeFileSync(join(path, "keep"), path)
  }
  return { dir, src, dst }
}

it("replaces populated directories and removes only its staging directory", async () => {
  const { dir, src, dst } = folders()
  await movePath(src, dst, true)
  expect(readFileSync(join(dst, "keep"), "utf8")).toBe(src)
  expect(readdirSync(dir)).toEqual(["dst"])
})

it.each([true, false])("keeps the target recoverable on failed publication, rollback=%s", async restore => {
  const { src, dst } = folders()
  let saved = ""
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (from === dst) saved = String(to)
    if (from === src || (!restore && from === saved)) throw new Error("busy")
    await native.rename(from, to)
  })
  const result = movePath(src, dst, true)
  await expect(result).rejects.toThrow()
  expect(saved).not.toBe("")
  expect(readFileSync(join(restore ? dst : saved, "keep"), "utf8")).toBe(dst)
  expect(readFileSync(join(src, "keep"), "utf8")).toBe(src)
  if (!restore) await expect(result).rejects.toThrow(saved)
})

it("allows an unrelated junction but refuses to replace its own target", async () => {
  const { dir, src, dst } = folders()
  const alias = join(dir, "alias")
  symlinkSync(src, alias, "junction")
  await expect(movePath(alias, src, true)).rejects.toThrow()
  expect(readFileSync(join(src, "keep"), "utf8")).toBe(src)
  await movePath(alias, dst, true)
  expect(readFileSync(join(dst, "keep"), "utf8")).toBe(src)
})

it("reports a retained backup but succeeds when cleanup stays busy after publication", async () => {
  const { dir, src, dst } = folders()
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  vi.mocked(rm).mockRejectedValue(Object.assign(new Error("busy"), { code: "EBUSY" }))
  try {
    await expect(movePath(src, dst, true)).resolves.toBeUndefined()
    expect(readFileSync(join(dst, "keep"), "utf8")).toBe(src)
    expect(vi.mocked(rm).mock.calls.length).toBeGreaterThan(1)
    const stage = readdirSync(dir).find(name => name.startsWith(".kamin-replace-"))
    expect(stage).toBeDefined()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(join(dir, stage ?? "")))
  } finally { warn.mockRestore() }
})
