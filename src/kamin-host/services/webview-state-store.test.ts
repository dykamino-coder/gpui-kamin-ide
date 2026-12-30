// A form archive that could not be deleted when its owner went away must not
// come back to that owner later (panel privacy recheck 7, Б5).
import type * as Fs from "node:fs"
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs"
import type * as Promises from "node:fs/promises"
import { rename } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"

const denied = new Set<string>()
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>()
  return {
    ...fs,
    renameSync: vi.fn(fs.renameSync),
  }
})
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof Promises>()
  return {
    ...fs,
    rename: vi.fn(fs.rename),
    unlink: async (path: string) => {
      if (denied.has(path)) throw Object.assign(new Error(`EPERM: ${path}`), { code: "EPERM" })
      await fs.unlink(path)
    },
  }
})

const { forgetViewStates, loadViewState, saveViewState } = await import("./webview-state-store.js")

const roots: string[] = []
afterEach(() => {
  denied.clear()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function archive() {
  const root = mkdtempSync(join(tmpdir(), "kamin-view-states-"))
  roots.push(root)
  const key = new ViewOwnerKey("pub.ext", "/ext", "form", "/project").storage()
  await saveViewState(root, key, { draft: "secret" })
  const dir = join(root, "webview-view-states")
  return { root, key, file: () => join(dir, readdirSync(dir).find(n => n.endsWith(".json")) ?? "missing") }
}

it.runIf(process.platform === "win32")("retries an asynchronous archive rename when sharing is temporarily denied", async () => {
  const { root, key } = await archive()
  vi.mocked(rename).mockImplementationOnce(() => { throw Object.assign(new Error("busy"), { code: "EACCES" }) })
  await saveViewState(root, key, { draft: "new" })
  expect(await loadViewState(root, key)).toEqual({ draft: "new" })
})

it.runIf(process.platform === "win32")("limits synchronous backup waits to 40 ms outside shutdown", async () => {
  const { retainPrevious } = await import("../store-recovery.js")
  const { root, file } = await archive()
  const failure = Object.assign(new Error("locked"), { code: "EPERM" })
  const clock = vi.spyOn(performance, "now").mockReturnValue(0)
  const wait = vi.spyOn(Atomics, "wait").mockReturnValue("timed-out")
  vi.mocked(renameSync).mockImplementation(() => { throw failure })
  try {
    for (const write of [
      () => { retainPrevious(file(), join(root, "previous")) },
    ]) {
      wait.mockClear()
      expect(write).toThrow(failure)
      expect(wait.mock.calls.map(call => call[3])).toEqual([10, 30])
    }
    wait.mockClear()
    expect(() => { retainPrevious(file(), join(root, "previous"), "exit") }).toThrow(failure)
    expect(wait.mock.calls.map(call => call[3])).toEqual([10, 30, 90])
  } finally {
    clock.mockRestore()
    wait.mockRestore()
    vi.mocked(renameSync).mockReset()
  }
})

it("a failed delete on disable does not hand the old draft back to the same owner", async () => {
  const { root, key, file } = await archive()
  denied.add(file())
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  await forgetViewStates(root, "pub.ext", "/ext", "form")
  expect(await loadViewState(root, key)).toBeUndefined()
  // Once the file can be deleted, the next read removes it for good.
  const stale = file()
  denied.clear()
  expect(await loadViewState(root, key)).toBeUndefined()
  expect(existsSync(stale)).toBe(false)
})

it("a new snapshot of the owner after a failed delete is read again", async () => {
  const { root, key, file } = await archive()
  denied.add(file())
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  await forgetViewStates(root, "pub.ext", "/ext", "form")
  denied.clear()
  await saveViewState(root, key, { draft: "new" })
  expect(await loadViewState(root, key)).toEqual({ draft: "new" })
})
