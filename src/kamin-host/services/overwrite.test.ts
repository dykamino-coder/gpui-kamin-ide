//! Inject native failures at publication and rollback, preserving unrelated files.
import { spawn } from "node:child_process"
import { once } from "node:events"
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

// Hold a real NT handle denying FILE_SHARE_DELETE until the native rename fails.
async function withLock(path: string, run: (release: () => void) => Promise<void>) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$file = [IO.File]::Open($env:KAMIN_TEST_LOCK, 'Open', 'Read', 'ReadWrite')",
    "try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() } finally { $file.Dispose() }",
  ].join("; ")
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, env: { ...process.env, KAMIN_TEST_LOCK: path },
  })
  const exit = once(child, "close")
  const release = () => { if (!child.stdin.writableEnded) child.stdin.end("\n") }
  try {
    await Promise.race([
      once(child.stdout, "data"),
      exit.then(() => { throw new Error("Could not acquire the file lock") }),
    ])
    await run(release)
  } finally {
    release()
    await exit
  }
}

it.runIf(process.platform === "win32").each([true, false])(
  "retries a locked directory and preserves both trees on timeout (release=%s)", async unlock => {
    const { dir, src, dst } = folders()
    await withLock(join(src, "keep"), async release => {
      const failures: string[] = []
      let attempts = 0
      vi.mocked(rename).mockImplementation(async (from, to) => {
        if (from !== src) { await native.rename(from, to); return; }
        attempts++
        try { await native.rename(from, to) }
        catch (err) {
          failures.push((err as NodeJS.ErrnoException).code ?? "")
          if (unlock) release()
          throw err
        }
      })
      const result = movePath(src, dst)
      if (unlock) await expect(result).resolves.toBeUndefined()
      else {
        await expect(result).rejects.toMatchObject({ path: src, dest: dst })
        await expect(result).rejects.toHaveProperty("code", failures.at(-1))
        expect(failures.at(-1)).toMatch(/^(EPERM|EACCES|EBUSY)$/)
        expect(readFileSync(join(src, "keep"), "utf8")).toBe(src)
      }
      expect(readFileSync(join(dst, "keep"), "utf8")).toBe(unlock ? src : dst)
      expect(readdirSync(dir).sort()).toEqual(unlock ? ["dst"] : ["dst", "src"])
      expect(failures.length).toBeGreaterThan(0)
      expect(attempts).toBeGreaterThan(1)
    })
  }, 60_000,
)

it.runIf(process.platform === "win32")("does not replace a file that appeared while waiting to move exclusively", async () => {
  const dir = tmp()
  const src = join(dir, "source")
  const dst = join(dir, "target")
  writeFileSync(src, "incoming")
  vi.mocked(rename).mockImplementationOnce(() => {
    writeFileSync(dst, "new occupant")
    throw Object.assign(new Error("locked"), { code: "EBUSY" })
  })
  await expect(movePath(src, dst, false)).rejects.toMatchObject({ code: "EEXIST" })
  expect(readFileSync(src, "utf8")).toBe("incoming")
  expect(readFileSync(dst, "utf8")).toBe("new occupant")
})

it("returns a permanent error immediately without moving the source", async () => {
  const { src, dst } = folders()
  const failure = Object.assign(new Error("cross-device"), { code: "EXDEV" })
  vi.mocked(rename).mockRejectedValueOnce(failure)
  await expect(movePath(src, dst)).rejects.toBe(failure)
  expect(rename).toHaveBeenCalledOnce()
  expect(readFileSync(join(src, "keep"), "utf8")).toBe(src)
  expect(readFileSync(join(dst, "keep"), "utf8")).toBe(dst)
})

it.runIf(process.platform === "win32")("does not move a different source that took the same name during retry", async () => {
  const { dir, src, dst } = folders()
  const held = join(dir, "held")
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (from !== src) { await native.rename(from, to); return; }
    await native.rename(src, held)
    mkdirSync(src)
    writeFileSync(join(src, "keep"), "replacement")
    throw Object.assign(new Error("locked"), { code: "EPERM" })
  })
  await expect(movePath(src, dst)).rejects.toMatchObject({ code: "ESTALE" })
  expect(readFileSync(join(held, "keep"), "utf8")).toBe(src)
  expect(readFileSync(join(src, "keep"), "utf8")).toBe("replacement")
  expect(readFileSync(join(dst, "keep"), "utf8")).toBe(dst)
})

it.runIf(process.platform === "win32")("does not schedule another attempt past the retry deadline", async () => {
  const dir = tmp()
  const dst = join(dir, "existing")
  writeFileSync(dst, "old")
  let now = 0
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now)
  const sharing = Object.assign(new Error("sharing violation"), { code: "EPERM" })
  vi.mocked(rename).mockImplementation(() => {
    if (vi.mocked(rename).mock.calls.length === 2) now += 251
    throw sharing
  })
  try {
    await expect(writeBytes(dst, Buffer.from("new"))).rejects.toBe(sharing)
    expect(rename).toHaveBeenCalledTimes(2)
    expect(readFileSync(dst, "utf8")).toBe("old")
    expect(readdirSync(dir)).toEqual(["existing"])
  } finally { clock.mockRestore() }
})
