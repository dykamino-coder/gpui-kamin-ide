import type * as Promises from "node:fs/promises"
import { readFile, writeFile } from "node:fs/promises"
import { expect, it, vi } from "vitest"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { deferred, testDirectories } from "../test-directories.js"
import { ViewArchive } from "./view-archive.js"
import { loadViewState, saveViewState } from "./webview-state-store.js"

vi.mock("node:fs/promises", { spy: true })
const fs = await vi.importActual<typeof Promises>("node:fs/promises")
const tmp = testDirectories()
const key = new ViewOwnerKey("demo", "/demo", "draft", "/project").storage()

it("retains a newer edit while an older save and clear race a shutdown", async () => {
  const root = tmp()
  const archive = new ViewArchive(root)
  const started = deferred<undefined>()
  const gate = deferred<undefined>()
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    started.resolve(undefined)
    await gate.promise
    await fs.writeFile(...args)
  })
  archive.save(key, "before")
  await started.promise
  const result = archive.flush()
  archive.forget("demo", "/demo", "draft")
  expect(archive.load(key)).toBeUndefined()
  archive.save(key, "after")
  expect(archive.load(key)).toBe("after")
  gate.resolve(undefined)
  expect(await result).toBe(true)
  expect(await loadViewState(root, key)).toBe("after")
})

it("never restores a stale disk value over a clear received during the read", async () => {
  const root = tmp()
  const archive = new ViewArchive(root)
  await saveViewState(root, key, "old")
  const gate = deferred<undefined>()
  vi.mocked(readFile).mockImplementationOnce(async (...args) => {
    await gate.promise
    return await fs.readFile(...args)
  })
  const read = archive.load(key)
  archive.save(key, undefined)
  gate.resolve(undefined)
  expect(await read).toBeUndefined()
  expect(await archive.flush()).toBe(true)
  expect(await loadViewState(root, key)).toBeUndefined()
})

it("keeps failed writes readable, reports failure and permits retry", async () => {
  const root = tmp()
  const archive = new ViewArchive(root)
  vi.mocked(writeFile).mockRejectedValueOnce(new Error("disk full"))
  archive.save(key, "new")
  expect(await archive.flush()).toBe(false)
  expect(archive.load(key)).toBe("new")
  expect(await archive.flush()).toBe(true)
  expect(await loadViewState(root, key)).toBe("new")
})

it("refuses immediately while a second draft is blocked and joins it at shutdown", async () => {
  const archive = new ViewArchive(tmp())
  const gate = deferred<undefined>()
  const other = new ViewOwnerKey("demo", "/demo", "other", "/project").storage()
  const start = deferred<undefined>()
  const blocked = deferred<undefined>()
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await start.promise
    await fs.writeFile(...args)
  }).mockRejectedValueOnce(new Error("disk full")).mockImplementationOnce(async (...args) => {
    blocked.resolve(undefined)
    await gate.promise
    await fs.writeFile(...args)
  })
  // Have both drafts in the next batch after the first writer finishes.
  archive.save(new ViewOwnerKey("demo", "/demo", "first", "/project").storage(), 0)
  archive.save(key, 1)
  archive.save(other, 2)
  const refused = archive.flush()
  start.resolve(undefined)
  try {
    await blocked.promise
    expect(await refused).toBe(false)
  } finally {
    gate.resolve(undefined)
    await archive.flush(true)
    expect(await archive.flush()).toBe(true)
  }
})
