import type * as Fs from "node:fs"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { getAllConfig, initConfig, onConfigChange } from "./config.js"
import { setWorkspaceFolderMirror } from "./workspace.js"

const source = vi.hoisted(() => ({
  read: vi.fn<() => string>(),
  changed: () => { /* intentionally silent */ },
}))

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof Fs>()
  return {
    ...fs,
    readFileSync: (path: string, encoding: BufferEncoding) =>
      path.endsWith("settings.json") ? source.read() : fs.readFileSync(path, encoding),
    watchFile: (_: string, _options: unknown, refresh: () => void) => { source.changed = refresh },
    unwatchFile: () => { source.changed = () => { /* intentionally silent */ } },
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

it("uses recoverable settings on first load, warns once per broken version and keeps good edits", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => { /* intentionally silent */ })
  source.read.mockReturnValue('{"demo.mode":"initial", "bad": }')
  setWorkspaceFolderMirror(data)
  expect(value()).toBe("initial")
  source.changed()
  expect(warn).toHaveBeenCalledTimes(1)
  source.read.mockReturnValue('{"demo.mode":"good"}')
  source.changed()
  source.read.mockReturnValue('{"demo.mode":"partial",')
  source.changed()
  source.changed()
  expect(warn).toHaveBeenCalledTimes(2)
  expect(value()).toBe("good")
  source.read.mockReturnValue('{"demo.mode":"partial2",')
  source.changed()
  expect(warn).toHaveBeenCalledTimes(3)
  expect(value()).toBe("good")
})

it("retries a busy changed file without a second change notification", () => {
  source.read.mockReturnValue('{"demo.mode":"before"}')
  setWorkspaceFolderMirror(data)
  const events: unknown[] = []
  const stop = onConfigChange(() => { events.push(value()) })
  try {
    source.read.mockImplementationOnce(() => failRead("EBUSY"))
      .mockImplementationOnce(() => failRead("EPERM")).mockReturnValue('{"demo.mode":"after"}')
    source.changed()
    vi.advanceTimersByTime(350)
    expect(value()).toBe("before")
    vi.advanceTimersByTime(350)
    expect(events).toEqual(["after"])
    vi.advanceTimersByTime(700)
    expect(source.read).toHaveBeenCalledTimes(4)
  } finally {
    stop()
  }
})

it("retries the first load as an initial parse and cancels retries on folder switch", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => { /* intentionally silent */ })
  source.read.mockImplementationOnce(() => failRead("EPERM")).mockReturnValue('{"demo.mode":"available",')
  setWorkspaceFolderMirror(data)
  vi.advanceTimersByTime(350)
  expect(value()).toBe("available")
  expect(warn).toHaveBeenCalledTimes(1)
  source.read.mockImplementationOnce(() => failRead("EBUSY"))
  source.changed()
  setWorkspaceFolderMirror(null)
  expect(vi.getTimerCount()).toBe(0)
})
