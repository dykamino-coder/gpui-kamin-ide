import type * as Fs from "node:fs"
import { mkdtempSync, rmSync } from "node:fs"
import type * as Promises from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { deferred } from "../test-directories.js"
import { getAllConfig, initConfig, onConfigChange } from "./config.js"
import { setWorkspaceFolderMirror } from "./workspace.js"

const source = vi.hoisted(() => ({
  read: vi.fn<() => string | Promise<string>>(),
  changed: () => { /* intentionally silent */ },
}))

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof Fs>()
  return {
    ...fs,
    watchFile: (_: string, _options: unknown, refresh: () => void) => { source.changed = refresh },
    unwatchFile: () => { source.changed = () => { /* intentionally silent */ } },
  }
})

vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof Promises>()
  return {
    ...fs,
    readFile: async (path: string, encoding: BufferEncoding) =>
      path.endsWith("settings.json") ? await source.read() : await fs.readFile(path, encoding),
  }
})

const data = mkdtempSync(join(tmpdir(), "kamin-settings-watch-"))
const value = () => getAllConfig()["demo.mode"]
function failRead(code: string): string { throw Object.assign(new Error(code), { code }) }

beforeAll(() => { initConfig(data) })
beforeEach(() => {
  vi.useFakeTimers()
  source.read.mockReset()
})
afterEach(() => {
  setWorkspaceFolderMirror(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})
afterAll(() => { rmSync(data, { recursive: true, force: true }) })

it("uses recoverable settings on first load, warns once per broken version and keeps good edits", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => { /* intentionally silent */ })
  source.read.mockReturnValue('{"demo.mode":"initial", "bad": }')
  setWorkspaceFolderMirror(data)
  await vi.advanceTimersByTimeAsync(0)
  expect(value()).toBe("initial")
  source.changed()
  await vi.advanceTimersByTimeAsync(0)
  expect(warn).toHaveBeenCalledTimes(1)
  source.read.mockReturnValue('{"demo.mode":"good"}')
  source.changed()
  await vi.advanceTimersByTimeAsync(0)
  source.read.mockReturnValue('{"demo.mode":"partial",')
  source.changed()
  await vi.advanceTimersByTimeAsync(0)
  source.changed()
  await vi.advanceTimersByTimeAsync(0)
  expect(warn).toHaveBeenCalledTimes(2)
  expect(value()).toBe("good")
  source.read.mockReturnValue('{"demo.mode":"partial2",')
  source.changed()
  await vi.advanceTimersByTimeAsync(0)
  expect(warn).toHaveBeenCalledTimes(3)
  expect(value()).toBe("good")
})

it("retries a busy changed file without a second change notification", async () => {
  source.read.mockReturnValue('{"demo.mode":"before"}')
  setWorkspaceFolderMirror(data)
  await vi.advanceTimersByTimeAsync(0)
  const events: unknown[] = []
  const stop = onConfigChange(() => { events.push(value()) })
  try {
    source.read.mockImplementationOnce(() => failRead("EBUSY"))
      .mockImplementationOnce(() => failRead("EPERM")).mockReturnValue('{"demo.mode":"after"}')
    source.changed()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(350)
    expect(value()).toBe("before")
    await vi.advanceTimersByTimeAsync(350)
    expect(events).toEqual(["after"])
    await vi.advanceTimersByTimeAsync(700)
    expect(source.read).toHaveBeenCalledTimes(4)
  } finally {
    stop()
  }
})

it("retries the first load as an initial parse and cancels retries on folder switch", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => { /* intentionally silent */ })
  source.read.mockImplementationOnce(() => failRead("EPERM")).mockReturnValue('{"demo.mode":"available",')
  setWorkspaceFolderMirror(data)
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(350)
  expect(value()).toBe("available")
  expect(warn).toHaveBeenCalledTimes(1)
  source.read.mockImplementationOnce(() => failRead("EBUSY"))
  source.changed()
  await vi.advanceTimersByTimeAsync(0)
  setWorkspaceFolderMirror(null)
  expect(vi.getTimerCount()).toBe(0)
})

it("compares settings once across projects without publishing a synthetic reset", async () => {
  source.read.mockReturnValue('{"demo.mode":"same"}')
  setWorkspaceFolderMirror(data)
  await vi.advanceTimersByTimeAsync(0)
  const listener = vi.fn()
  const stop = onConfigChange(listener)
  try {
    setWorkspaceFolderMirror(join(data, "other"))
    await vi.advanceTimersByTimeAsync(0)
    expect(value()).toBe("same")
    expect(listener).not.toHaveBeenCalled()
  } finally { stop() }
})

it("ignores a delayed read from an earlier visit to the same folder", async () => {
  const old = deferred<string>()
  source.read.mockReturnValueOnce(old.promise).mockReturnValue('{"demo.mode":"new"}')
  setWorkspaceFolderMirror(data)
  setWorkspaceFolderMirror(null)
  setWorkspaceFolderMirror(data)
  await vi.advanceTimersByTimeAsync(0)
  old.resolve('{"demo.mode":"old"}')
  await vi.advanceTimersByTimeAsync(0)
  expect(value()).toBe("new")
})
