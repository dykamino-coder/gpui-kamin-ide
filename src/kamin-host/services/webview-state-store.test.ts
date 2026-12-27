// A form archive that could not be deleted when its owner went away must not
// come back to that owner later (panel privacy recheck 7, Б5).
import type * as nodeFs from "node:fs"
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"

const denied = new Set<string>()
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof nodeFs>()
  return {
    ...fs,
    renameSync: vi.fn(fs.renameSync),
    unlinkSync: (path: string) => {
      if (denied.has(path)) throw Object.assign(new Error(`EPERM: ${path}`), { code: "EPERM" })
      fs.unlinkSync(path)
    },
  }
})

const { forgetViewStates, loadViewState, saveViewState } = await import("./webview-state-store.js")

const roots: string[] = []
afterEach(() => {
  denied.clear()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function archive(): { root: string, key: string, file: () => string } {
  const root = mkdtempSync(join(tmpdir(), "kamin-view-states-"))
  roots.push(root)
  const key = new ViewOwnerKey("pub.ext", "/ext", "form", "/project").storage()
  saveViewState(root, key, { draft: "secret" })
  const dir = join(root, "webview-view-states")
  return { root, key, file: () => join(dir, readdirSync(dir).find(n => n.endsWith(".json")) ?? "missing") }
}

it.runIf(process.platform === "win32")("retries a synchronous archive rename when sharing is temporarily denied", () => {
  const { root, key } = archive()
  vi.mocked(renameSync).mockImplementationOnce(() => { throw Object.assign(new Error("busy"), { code: "EACCES" }) })
  saveViewState(root, key, { draft: "new" })
  expect(loadViewState(root, key)).toEqual({ draft: "new" })
})

it.runIf(process.platform === "win32")("limits synchronous draft and backup waits to 40 ms outside shutdown", async () => {
  const { retainPrevious } = await import("../store-recovery.js")
  const { root, key, file } = archive()
  const failure = Object.assign(new Error("locked"), { code: "EPERM" })
  const clock = vi.spyOn(performance, "now").mockReturnValue(0)
  const wait = vi.spyOn(Atomics, "wait").mockReturnValue("timed-out")
  vi.mocked(renameSync).mockImplementation(() => { throw failure })
  try {
    for (const write of [
      () => { saveViewState(root, key, { draft: "blocked" }) },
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

it("a failed delete on disable does not hand the old draft back to the same owner", () => {
  const { root, key, file } = archive()
  denied.add(file())
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  forgetViewStates(root, "pub.ext", "/ext", "form")
  expect(loadViewState(root, key)).toBeUndefined()
  // Once the file can be deleted, the next read removes it for good.
  const stale = file()
  denied.clear()
  expect(loadViewState(root, key)).toBeUndefined()
  expect(existsSync(stale)).toBe(false)
})

it("a new snapshot of the owner after a failed delete is read again", () => {
  const { root, key, file } = archive()
  denied.add(file())
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  forgetViewStates(root, "pub.ext", "/ext", "form")
  denied.clear()
  saveViewState(root, key, { draft: "new" })
  expect(loadViewState(root, key)).toEqual({ draft: "new" })
})
