import { execFileSync } from "node:child_process"
import type * as Promises from "node:fs/promises"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { setStoreReporter } from "../store-recovery.js"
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

it.each(["short", "age", "bytes", "error"])("one draft notice and automatic dismissal (%s)", async mode => {
  const archive = new ViewArchive(tmp())
  const gate = deferred<undefined>()
  const entered = deferred<undefined>()
  const emit = vi.fn()
  vi.useFakeTimers()
  setStoreReporter(emit)
  try {
    vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
      entered.resolve(undefined)
      await gate.promise
      if (mode === "error") throw new Error("disk full")
      await fs.writeFile(...args)
    })
    archive.save(key, "first")
    await entered.promise
    if (mode === "error") {
      gate.resolve(undefined)
      expect(await archive.flush()).toBe(false)
    } else {
      await vi.advanceTimersByTimeAsync(22_000)
      archive.save(key, "replacement")
      expect(emit).not.toHaveBeenCalled()
      if (mode === "bytes") {
        const limit = 16 * 1024 * 1024
        archive.save(key, "smaller", limit - 1)
        archive.save(key, "same size", limit - 1)
        expect(emit).not.toHaveBeenCalled()
        archive.save("other", "extra", 1)
      }
      if (mode === "age") await vi.advanceTimersByTimeAsync(8000)
    }
    if (mode !== "short") {
      expect(emit).toHaveBeenCalledWith("kamin:notification:show", expect.objectContaining({
        id: "storage:webview-view-states", sticky: true,
      }))
      if (mode !== "error") await vi.advanceTimersByTimeAsync(31_000)
      expect(emit).toHaveBeenCalledTimes(1)
    }
    gate.resolve(undefined)
    expect(await archive.flush()).toBe(true)
    await vi.advanceTimersByTimeAsync(31_000)
    if (mode === "short") expect(emit).not.toHaveBeenCalled()
    else {
      expect(emit).toHaveBeenCalledTimes(2)
      expect(emit).toHaveBeenLastCalledWith("kamin:notification:dismiss", { id: "storage:webview-view-states" })
    }
  } finally {
    gate.resolve(undefined)
    setStoreReporter(undefined)
    vi.useRealTimers()
  }
})

it("does not let a damaged neighbor block a fresh draft after disable", async () => {
  const root = tmp()
  await saveViewState(root, key, "old")
  const bad = join(root, "webview-view-states", `${"b".repeat(64)}.json`)
  await writeFile(bad, "{")
  const archive = new ViewArchive(root)
  archive.forget("demo", "/demo", "draft")
  archive.save(key, "after")
  expect(await archive.flush()).toBe(true)
  expect(await loadViewState(root, key)).toBe("after")
  expect(await readFile(bad, "utf8")).toBe("{")
})

it.each(["forget", "evict"])("retains the latest intent when Node exits immediately after %s", async mode => {
  const root = tmp()
  await saveViewState(root, key, "old")
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { WebviewStateCache } = require("./src/exthost/api/webview-state-cache.ts")
    const storage = require("./src/kamin-host/services/storage.ts")
    storage.initStorage(process.argv[1])
    const cache = new WebviewStateCache({
      queueViewState: storage.saveWebviewState, forgetViewStates: storage.forgetWebviewStates,
    })
    if (process.argv[3] === "forget") cache.forgetOwner("demo", "/demo", "draft")
    else {
      cache.set(process.argv[2], "newest")
      for (let i = 0; i < 8; i++) cache.set(JSON.stringify(["demo", "/demo", "other" + i, null]), "another")
    }
    process.exit(0)
  `, root, key, mode], { timeout: 8000 })
  expect(await loadViewState(root, key)).toBe(mode === "forget" ? undefined : "newest")
})
