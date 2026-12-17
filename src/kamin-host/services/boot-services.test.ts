import { EventEmitter } from "node:events"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { PtySessions } from "../../../extensions/claude-bridge/packages/host/pty-sessions.js"
import { isProfileSizedRoot } from "./profile-root.js"
import { setRendererSink, stopWorkspaceWatch, watchWorkspace } from "./watcher.js"

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(), watch: vi.fn(), loaded: new Set<string>(),
}))
vi.mock("@homebridge/node-pty-prebuilt-multiarch", () => {
  mocks.loaded.add("pty")
  return { spawn: mocks.spawn }
})
vi.mock("../../../extensions/claude-bridge/packages/host/shells.js", () => ({ discoverShells: () => Promise.resolve([]) }))
vi.mock("chokidar", () => {
  mocks.loaded.add("chokidar")
  return { watch: mocks.watch }
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv("KAMIN_WATCHER", "chokidar")
})
afterEach(() => {
  stopWorkspaceWatch()
  setRendererSink(null)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it("does not load the terminal or watcher at host import", () => {
  expect([...mocks.loaded]).toEqual([])
})

it("does not spawn a terminal after disposal during discovery", async () => {
  const ptys = new PtySessions({ onData: vi.fn(), onExit: vi.fn() }, () => import("@homebridge/node-pty-prebuilt-multiarch"))
  const pending = ptys.createSession({})
  ptys.disposeAllSessions()
  await expect(pending).rejects.toThrow("cancelled")
  expect(mocks.spawn).not.toHaveBeenCalled()
})

it("recognises POSIX home and volume roots without folding case", () => {
  vi.stubEnv("USERPROFILE", undefined)
  vi.stubEnv("HOME", "/home/Example/")
  expect(isProfileSizedRoot("/home/Example")).toBe(true)
  expect(isProfileSizedRoot("/home/example")).toBe(false)
  expect(isProfileSizedRoot("/")).toBe(true)
  expect(isProfileSizedRoot("C:\\Users\\Example")).toBe(true)
})

function stream() {
  const source = Object.assign(new EventEmitter(), { close: vi.fn() })
  mocks.watch.mockReturnValueOnce(source)
  return source
}

it("retires the previous watcher immediately and drops delayed starts and stale events", async () => {
  const root = join(process.cwd(), "project")
  const old = stream()
  const batch = vi.fn()
  setRendererSink(batch)
  watchWorkspace(root)
  await vi.dynamicImportSettled()
  expect(mocks.watch).toHaveBeenCalledOnce()
  old.emit("change", join(root, "a.ts"))
  old.emit("error", Object.assign(new Error("watch lost"), { code: "ENOSPC" }))
  watchWorkspace(join(root, "second"), 4000)
  expect(old.close).toHaveBeenCalledOnce()
  old.emit("change", join(root, "b.ts"))
  stopWorkspaceWatch()
  await vi.advanceTimersByTimeAsync(10000)
  expect(mocks.watch).toHaveBeenCalledOnce()
  expect(batch).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it("prunes vendor roots before traversal while watching worktrees inside hidden directories", async () => {
  const root = join(process.cwd(), ".codex", "trees", "project")
  stream()
  watchWorkspace(root)
  await vi.dynamicImportSettled()
  const { ignored: ignore } = mocks.watch.mock.calls[0]?.[1] as { ignored: (file: string) => boolean }
  expect(ignore(root)).toBe(false)
  expect(ignore(join(root, "src", "file.ts"))).toBe(false)
  expect(ignore(join(root, "a", "node_modules"))).toBe(true)
  expect(ignore(join(root, "node_modules", "pkg"))).toBe(true)
  expect(ignore(join(root, ".git"))).toBe(true)
  expect(ignore(join(root, "distillery"))).toBe(false)
})
