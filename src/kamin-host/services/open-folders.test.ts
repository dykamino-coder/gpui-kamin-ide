import { unwatchFile, watchFile } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { deferred, testDirectories } from "../test-directories.js"
import { OpenFolders } from "./open-folders.js"

const changes = new Map<string, (now: { nlink: number }, before: { nlink: number }) => void>()
vi.mock("node:fs", { spy: true })
const tmp = testDirectories()
const folder = tmp()
const snapshot = {
  projects: [{ id: "p", folderPath: folder, createdAt: 0 }],
  sessions: [{ id: "a", name: "A", projectId: "p", createdAt: 0, lastOpened: 1, open: true }],
  activeSessionId: "a",
}

function setup(read: () => Promise<string>) {
  vi.mocked(watchFile).mockImplementation((...args) => {
    const listener = args.at(-1) as Parameters<typeof changes.set>[1]
    changes.set(String(args[0]), listener)
    return {} as ReturnType<typeof watchFile>
  })
  vi.mocked(unwatchFile).mockImplementation(path => { changes.delete(String(path)) })
  const files = new OpenFolders(path => path, read)
  files.follow(snapshot)
  return files
}
afterEach(() => {
  changes.clear()
  vi.resetAllMocks()
  vi.useRealTimers()
})

it("limits the wait at READY, accepts a late read and discards closed projects", async () => {
  vi.useFakeTimers()
  const gate = deferred<string>()
  const files = setup(() => gate.promise)
  const ready = vi.fn()
  const done = files.beforeReady().then(ready)
  await vi.advanceTimersByTimeAsync(8)
  expect(ready).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await done
  expect(files.get(folder)).toBeUndefined()
  gate.resolve("warm")
  await gate.promise
  expect(files.get(folder)).toBe("warm")
  files.follow(null)
  expect(files.get(folder)).toBeUndefined()
  expect(changes.size).toBe(0)
})

it("a missing settings file is one warm result even when watchFile also reports its absence", async () => {
  const read = vi.fn(() => Promise.resolve("{}"))
  const files = setup(read)
  changes.get(folder)?.({ nlink: 0 }, { nlink: 0 })
  await files.beforeReady()
  expect(read).toHaveBeenCalledOnce()
  expect(files.get(folder)).toBe("{}")
  files.follow(null)
})

it("a delayed refresh cannot replace our own setting or a new opening", async () => {
  const gate = deferred<string>()
  const files = setup(() => gate.promise)
  const listener = vi.fn()
  files.listen(folder, listener)
  changes.get(folder)?.({ nlink: 1 }, { nlink: 0 })
  files.remember(join(folder, "."), "new")
  gate.resolve("old")
  await gate.promise
  expect(files.get(folder)).toBe("new")
  expect(listener).not.toHaveBeenCalled()
  files.follow(null)
})

it("keeps settings live until the workspace also leaves a closed project", async () => {
  const files = setup(() => Promise.resolve("settings"))
  await files.beforeReady()
  const changed = vi.fn()
  const stop = files.listen(folder, changed)
  files.follow({ ...snapshot, sessions: [] })
  changes.get(folder)?.({ nlink: 1 }, { nlink: 1 })
  await files.beforeReady()
  expect(changed).toHaveBeenCalledWith("settings")
  stop?.()
  expect(changes.size).toBe(0)
})
