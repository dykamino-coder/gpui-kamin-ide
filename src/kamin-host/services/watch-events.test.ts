// Feed native callbacks into both watcher consumers, with counted metadata reads.
import { EventEmitter } from "node:events"
import type * as nodeFs from "node:fs"
import { writeFileSync } from "node:fs"
import type * as asyncFs from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { applyFsEventBatch, clearIndex, ensureIndex, getIndex, initIndexCacheDir } from "./file-index.js"
import { addEventSink, type FsEvent, stopWorkspaceWatch, watchWorkspace } from "./watcher.js"

const mocks = vi.hoisted(() => ({ watch: vi.fn(), sync: vi.fn(), read: vi.fn() }))
vi.mock("node:fs", async original => {
  const fs = await original<typeof nodeFs>()
  return { ...fs, watch: mocks.watch, statSync: mocks.sync.mockImplementation(fs.statSync) }
})
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof asyncFs>()
  return { ...fs, lstat: mocks.read.mockImplementation(fs.lstat) }
})

const tmp = testDirectories()
let root: string
let report: (event: string, name: string) => void
let events: FsEvent[]
let unsubscribe: () => void
beforeEach(async () => {
  root = tmp()
  initIndexCacheDir(tmp())
  writeFileSync(join(root, "a.ts"), "old")
  await ensureIndex(root)
  mocks.read.mockClear()
  mocks.sync.mockClear()
  mocks.watch.mockImplementationOnce((_root, _options, callback: typeof report) => {
    report = callback
    return Object.assign(new EventEmitter(), { close: vi.fn() })
  })
  events = []
  unsubscribe = addEventSink((batch, index) => {
    events.push(...batch)
    void applyFsEventBatch(index)
  })
  watchWorkspace(root)
})
afterEach(() => {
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
