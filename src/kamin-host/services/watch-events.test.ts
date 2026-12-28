// Feed names of the system into the watcher, with counted lookups.
import { EventEmitter } from "node:events"
import type * as nodeFs from "node:fs"
import { writeFileSync } from "node:fs"
import type * as asyncFs from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { addEventSink, type FsEvent, watchWorkspace } from "./watcher.js"

const mocks = vi.hoisted(() => ({ watch: vi.fn(), sync: vi.fn(), read: vi.fn() }))
vi.mock("node:fs", async original => {
  const fs = await original<typeof nodeFs>()
  return { ...fs, watch: mocks.watch, statSync: mocks.sync.mockImplementation(fs.statSync) }
})
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof asyncFs>()
  return { ...fs, stat: mocks.read.mockImplementation(fs.stat) }
})

const tmp = testDirectories()
let report: (event: string, name: string | null) => void
let events: FsEvent[]
let unsubscribe: () => void
beforeEach(() => {
  const root = tmp()
  writeFileSync(join(root, "a.ts"), "old")
  mocks.read.mockClear()
  mocks.sync.mockClear()
  mocks.watch.mockImplementationOnce((_root, _options, callback: typeof report) => {
    report = callback
    return Object.assign(new EventEmitter(), { close: vi.fn() })
  })
  events = []
  unsubscribe = addEventSink((batch) => { events.push(...batch) })
  watchWorkspace(root)
})
afterEach(() => {
  unsubscribe()
  watchWorkspace(null)
  vi.restoreAllMocks()
})

const failure = (code: string) => Object.assign(new Error(code), { code })
const kinds = (...expected: FsEvent["kind"][]) =>
  vi.waitFor(() => { expect(events.map(e => e.kind)).toEqual(expected) }, { timeout: 3000 })

it("uses one async lookup for a change burst and delivers every notification", async () => {
  for (let i = 0; i < 500; i++) report("change", "a.ts")
  await vi.waitFor(() => { expect(events).toHaveLength(500) })
  expect([mocks.sync.mock.calls.length, mocks.read.mock.calls.length]).toEqual([0, 1])
})

it("retries uncertain renames in order", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  mocks.read.mockRejectedValueOnce(failure("EACCES"))
  for (const kind of ["rename", "change", "rename", "change"]) report(kind, "a.ts")
  await kinds("add", "change", "add", "change")
  expect(warn).toHaveBeenCalled()
  expect(mocks.read).toHaveBeenCalledTimes(5)
})

it("starts structural lookups immediately and preserves delete then recreate order", async () => {
  mocks.read.mockRejectedValueOnce(failure("ENOENT"))
  report("rename", "a.ts")
  expect(mocks.read).toHaveBeenCalledOnce()
  report("rename", "a.ts")
  await kinds("unlink", "unlinkDir", "add")
})

it("reports a change instead of a deletion when access remains denied", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  for (let i = 0; i < 3; i++) mocks.read.mockRejectedValueOnce(failure("EACCES"))
  report("rename", "a.ts")
  await kinds("change")
  expect(warn).toHaveBeenCalledTimes(3)
})

it("retains earlier changes when a file disappears before the lookup", async () => {
  report("change", "missing.ts")
  report("rename", "missing.ts")
  await kinds("change", "unlink", "unlinkDir")
})

it("says nothing about events the system lost", async () => {
  report("rename", null)
  report("change", "a.ts")
  await kinds("change")
})
