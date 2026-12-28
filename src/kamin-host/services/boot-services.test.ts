import { EventEmitter } from "node:events"
import type * as nodeFs from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { isProfileSizedRoot } from "./profile-root.js"
import { addEventSink, type FsEvent, watchWorkspace } from "./watcher.js"

type Listener = (event: "rename" | "change", name: string | null) => void
const mocks = vi.hoisted(() => ({ watch: vi.fn() }))
vi.mock("node:fs", async (original) => ({ ...await original<typeof nodeFs>(), watch: mocks.watch }))

let batches: FsEvent[][] = []
let unsubscribe = (): void => { /* nothing yet */ }
beforeEach(() => {
  vi.useFakeTimers()
  batches = []
  unsubscribe = addEventSink((batch) => { batches.push(batch) })
})
afterEach(() => {
  unsubscribe()
  watchWorkspace(null)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it("recognises POSIX home and volume roots without folding case", () => {
  vi.stubEnv("USERPROFILE", undefined)
  vi.stubEnv("HOME", "/home/Example/")
  expect(isProfileSizedRoot("/home/Example")).toBe(true)
  expect(isProfileSizedRoot("/home/example")).toBe(false)
  expect(isProfileSizedRoot("/")).toBe(true)
  expect(isProfileSizedRoot("C:\\Users\\Example")).toBe(true)
})

/** Watches `root`; `report` is the system telling of a changed name. */
function start(root: string) {
  const source = Object.assign(new EventEmitter(), { close: vi.fn() })
  let report: Listener | undefined
  mocks.watch.mockImplementationOnce((_root: string, _options: unknown, listener: Listener) => { report = listener; return source })
  watchWorkspace(root)
  return { source, report: (event: "rename" | "change", name: string) => { report?.(event, name) } }
}

it("retires the previous watcher immediately and drops its restart and stale events", async () => {
  const root = join(process.cwd(), "project")
  const old = start(root)
  expect(mocks.watch).toHaveBeenCalledExactlyOnceWith(root, { recursive: true }, expect.any(Function))
  old.report("rename", "a.ts")
  old.source.emit("error", Object.assign(new Error("watch lost"), { code: "ENOSPC" }))
  start(join(root, "second"))
  expect(old.source.close).toHaveBeenCalledOnce()
  old.report("rename", "b.ts")
  watchWorkspace(null)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(mocks.watch).toHaveBeenCalledTimes(2)
  expect(batches).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it("starts again after the system lost the watch", async () => {
  const root = join(process.cwd(), "project")
  const first = start(root)
  first.source.emit("error", Object.assign(new Error("watch lost"), { code: "ENOSPC" }))
  await vi.advanceTimersByTimeAsync(5000)
  expect(first.source.close).toHaveBeenCalledOnce()
  expect(mocks.watch).toHaveBeenCalledTimes(2)
})

it("skips vendor folders inside the project, whatever folder the project itself is in", async () => {
  const root = join(process.cwd(), ".codex", "trees", "project")
  const { report } = start(root)
  const gone = [join("src", "file.ts"), "distillery"]
  for (const name of [...gone, join("a", "node_modules"), join("node_modules", "pkg"), ".git"]) report("rename", name)
  await vi.advanceTimersByTimeAsync(100)
  await vi.waitFor(() => { expect(batches).toHaveLength(1); })
  expect(batches).toEqual([gone.flatMap(name => ["unlink", "unlinkDir"].map(kind => ({ kind, path: join(root, name) })))])
})

it("watches only while somebody listens", () => {
  unsubscribe()
  const { source } = start(join(process.cwd(), "project"))
  expect(mocks.watch).not.toHaveBeenCalled()
  const first = addEventSink(() => undefined)
  unsubscribe = addEventSink(() => undefined)
  expect(mocks.watch).toHaveBeenCalledOnce()
  first()
  expect(source.close).not.toHaveBeenCalled()
  unsubscribe()
  expect(source.close).toHaveBeenCalledOnce()
})
