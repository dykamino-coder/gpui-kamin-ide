// Feed native callbacks into both watcher consumers, with counted metadata reads.
import { EventEmitter } from "node:events"
import type * as nodeFs from "node:fs"
import { unlinkSync, writeFileSync } from "node:fs"
import type * as asyncFs from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { applyFsEventBatch, clearIndex, ensureIndex, getIndex, initIndexCacheDir, setWalkListener } from "./file-index.js"
import type * as indexWalk from "./index-walk.js"
import { findFile, textSearch } from "./search.js"
import { addEventSink, type FsEvent, stopWorkspaceWatch, watchWorkspace } from "./watcher.js"

const mocks = vi.hoisted(() => ({ watch: vi.fn(), list: vi.fn(), walk: vi.fn(), sync: vi.fn(), read: vi.fn() }))
vi.mock("node:fs", async original => {
  const fs = await original<typeof nodeFs>()
  return { ...fs, watch: mocks.watch, statSync: mocks.sync.mockImplementation(fs.statSync) }
})
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof asyncFs>()
  return { ...fs, lstat: mocks.read.mockImplementation(fs.lstat), readdir: mocks.list.mockImplementation(fs.readdir) }
})

vi.mock("./index-walk.js", async original => {
  const io = await original<typeof indexWalk>()
  return { ...io, walk: mocks.walk.mockImplementation(io.walk) }
})

const tmp = testDirectories()
let root: string
let report: (event: string, name: string | null) => void
let events: FsEvent[]
let recoveries: string[]
let generation: number | undefined
let unsubscribe: () => void
beforeEach(async () => {
  root = tmp()
  initIndexCacheDir(tmp())
  writeFileSync(join(root, "a.ts"), "old")
  await ensureIndex(root)
  mocks.walk.mockClear()
  mocks.read.mockClear()
  mocks.sync.mockClear()
  mocks.watch.mockImplementationOnce((_root, _options, callback: typeof report) => {
    report = callback
    return Object.assign(new EventEmitter(), { close: vi.fn() })
  })
  events = []
  recoveries = []
  generation = undefined
  setWalkListener((walked, folder) => {
    generation = walked
    if (folder) recoveries.push(folder)
  })
  unsubscribe = addEventSink((batch, index) => {
    events.push(...batch)
    void applyFsEventBatch(index)
  })
  watchWorkspace(root)
})
afterEach(() => {
  setWalkListener(undefined)
  unsubscribe()
  stopWorkspaceWatch()
  clearIndex()
  vi.restoreAllMocks()
})

it("uses one async lookup for a change burst and delivers every notification", async () => {
  writeFileSync(join(root, "a.ts"), "new text")
  for (let i = 0; i < 500; i++) report("change", "a.ts")
  await vi.waitFor(() => { expect(events).toHaveLength(500) })
  await applyFsEventBatch([])
  expect(getIndex()[0]?.size).toBe(8)
  expect([mocks.sync.mock.calls.length, mocks.read.mock.calls.length]).toEqual([0, 1])
})

it("retries uncertain renames in order without deleting indexed data", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  mocks.read.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EACCES" }))
  report("rename", "a.ts")
  report("change", "a.ts")
  report("rename", "a.ts")
  report("change", "a.ts")
  await vi.waitFor(() => { expect(events).toHaveLength(4) }, { timeout: 3000 })
  await applyFsEventBatch([])
  expect(events.map(e => e.kind)).toEqual(["add", "change", "add", "change"])
  expect(warn).toHaveBeenCalled()
  expect(mocks.read).toHaveBeenCalledTimes(5)
  expect(getIndex()[0]?.size).toBe(3)
})

it("starts structural lookups immediately and preserves delete then recreate order", async () => {
  mocks.read.mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }))
  report("rename", "a.ts")
  expect(mocks.read).toHaveBeenCalledOnce()
  report("rename", "a.ts")
  await vi.waitFor(() => { expect(events.map(e => e.kind)).toEqual(["unlink", "unlinkDir", "add"]) })
  await applyFsEventBatch([])
  expect(getIndex()[0]?.size).toBe(3)
})

it("preserves the index and reports an invalidation when access remains denied", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  for (let i = 0; i < 3; i++) mocks.read.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EACCES" }))
  report("rename", "a.ts")
  await vi.waitFor(() => { expect(events.map(e => e.kind)).toEqual(["change"]) }, { timeout: 3000 })
  await applyFsEventBatch([])
  expect(warn).toHaveBeenCalledTimes(3)
  expect(getIndex()[0]?.size).toBe(3)
})

it("retains earlier changes when a file disappears before the metadata read", async () => {
  report("change", "missing.ts")
  report("rename", "missing.ts")
  await vi.waitFor(() => { expect(events.map(e => e.kind)).toEqual(["change", "unlink", "unlinkDir"]) })
})

it("reconciles lost adds, changes and removals in one walk after a nameless burst", async () => {
  const removed = join(root, "removed.ts")
  writeFileSync(removed, "gone")
  report("rename", "removed.ts")
  await vi.waitFor(() => { expect(events).toHaveLength(1) }, { timeout: 5000 })
  await applyFsEventBatch([])
  events.length = 0
  mocks.walk.mockClear()
  unlinkSync(removed)
  writeFileSync(join(root, "a.ts"), "changed content")
  writeFileSync(join(root, "new.ts"), "needle")
  for (let i = 0; i < 21; i++) report("rename", null)
  await vi.waitFor(() => { expect(getIndex().map(f => f.rel)).toEqual(["a.ts", "new.ts"]) }, { timeout: 5000 })
  expect(getIndex()[0]?.size).toBe(15)
  expect(recoveries).toEqual([root])
  expect(findFile("new.ts")).toHaveLength(1)
  expect(generation).toBeDefined()
  expect((await textSearch("needle", generation)).hits).toHaveLength(1)
  expect(mocks.walk).toHaveBeenCalledOnce()
  expect(events).toEqual(expect.arrayContaining([
    { kind: "add", path: join(root, "new.ts") },
    { kind: "unlink", path: removed },
    { kind: "change", path: join(root, "a.ts") },
  ]))
})

it("does not keep walking during continuous traffic and cancels a pending gap on close", async () => {
  vi.useFakeTimers()
  try {
    for (let i = 0; i < 30; i++) {
      report("change", null)
      await vi.advanceTimersByTimeAsync(60)
    }
    expect(mocks.walk).not.toHaveBeenCalled()
    stopWorkspaceWatch()
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.walk).not.toHaveBeenCalled()
    expect(events).toEqual([])
  } finally { vi.useRealTimers() }
})

it("keeps one trailing recovery for gaps during a walk, without overlapping it", async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const entered = vi.fn()
  const original = await vi.importActual<typeof indexWalk>("./index-walk.js")
  mocks.walk.mockImplementationOnce(async (...args: Parameters<typeof original.walk>) => {
    const result = await original.walk(...args)
    entered()
    await gate
    return result
  })
  report("rename", "")
  try {
    await vi.waitFor(() => { expect(entered).toHaveBeenCalledOnce() }, { timeout: 5000 })
    writeFileSync(join(root, "during.ts"), "late")
    report("rename", null)
    report("rename", null)
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(mocks.walk).toHaveBeenCalledOnce()
  } finally { release() }
  await vi.waitFor(() => { expect(getIndex().some(f => f.rel === "during.ts")).toBe(true) }, { timeout: 5000 })
  expect(mocks.walk).toHaveBeenCalledTimes(2)
})

it("does not publish a walk after its watcher has stopped", async () => {
  mocks.walk.mockImplementationOnce(() => {
    stopWorkspaceWatch()
    return Promise.resolve([])
  })
  report("rename", null)
  await vi.waitFor(() => { expect(mocks.walk).toHaveBeenCalledOnce() }, { timeout: 5000 })
  await applyFsEventBatch([])
  expect(getIndex().map(file => file.rel)).toEqual(["a.ts"])
  expect(events).toEqual([])
  expect(recoveries).toEqual([])
})

it("keeps inaccessible rows during recovery instead of announcing false deletions", async () => {
  mocks.list.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EACCES" }))
  report("rename", null)
  await vi.waitFor(() => { expect(events).toHaveLength(1) }, { timeout: 5000 })
  expect(recoveries).toEqual([root])
  expect(getIndex().map(file => file.rel)).toEqual(["a.ts"])
  expect(events).toEqual([{ kind: "change", path: join(root, "a.ts") }])
})

it.each([
  ["target/build.log", 400],
  ["a.ts", 3100],
] as const)("bounds recovery while a writer updates %s and waits for a new gap before repeating", async (name, deadline) => {
  // Keep filesystem latency out of the timer assertion and let named batches drain.
  const info = await vi.importActual<typeof asyncFs>("node:fs/promises")
  const stat = await info.lstat(join(root, "a.ts"))
  const previous = mocks.read.getMockImplementation()
  mocks.read.mockResolvedValue(stat)
  vi.useFakeTimers()
  try {
    report("rename", null)
    for (let elapsed = 0; elapsed < deadline; elapsed += 100) {
      report("change", name)
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(mocks.walk).toHaveBeenCalledOnce()
    vi.useRealTimers()
    await vi.waitFor(() => { expect(recoveries).toEqual([root]) }, { timeout: 5000 })
    vi.useFakeTimers()
    report("change", name)
    await vi.advanceTimersByTimeAsync(7000)
    expect(mocks.walk).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    if (previous) mocks.read.mockImplementation(previous)
  }
})
