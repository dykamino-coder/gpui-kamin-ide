import type * as Promises from "node:fs/promises"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { initConfig, initialSettings, updateConfig } from "../services/config.js"
import { globalUpdate, initStorage } from "../services/storage.js"
import { setWorkspaceFolderMirror } from "../services/workspace.js"
import { deferred, testDirectories } from "../test-directories.js"
import { buildStorageHost } from "./child-proxies.js"
import { flushChildStorage } from "./flush-storage.js"

vi.mock("node:fs/promises", { spy: true })
const fs = await vi.importActual<typeof Promises>("node:fs/promises")
const tmp = testDirectories()

async function open() {
  const dir = tmp()
  setWorkspaceFolderMirror(dir)
  initStorage(dir)
  initConfig(dir)
  await initialSettings()
  return dir
}

it("serializes updates through two spellings of one settings path", async () => {
  const dir = await open()
  try {
    const first = updateConfig("one", 1, 2)
    setWorkspaceFolderMirror(process.platform === "win32" ? dir.toUpperCase() : `${dir}/.`)
    await Promise.all([first, updateConfig("two", 2, 2)])
    expect(JSON.parse(await readFile(join(dir, ".vscode", "settings.json"), "utf8"))).toEqual({ one: 1, two: 2 })
  } finally { setWorkspaceFolderMirror(null) }
})

it("retains a refused update in the close result even if the next one succeeds", async () => {
  await open()
  try {
    vi.mocked(writeFile).mockRejectedValueOnce(new Error("disk full"))
    const first = expect(updateConfig("one", 1, 2)).rejects.toThrow("disk full")
    const next = updateConfig("two", 2, 2)
    expect(await flushChildStorage(true)).toBe(false)
    await Promise.all([first, next])
  } finally { setWorkspaceFolderMirror(null) }
})

it("rechecks all writers after a late secret and global update during close", async () => {
  const dir = await open()
  globalUpdate("demo", "k", "old")
  await flushChildStorage()
  const gate = deferred<undefined>()
  const started = deferred<undefined>()
  const seal = deferred<string>()
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    started.resolve(undefined)
    await gate.promise
    await fs.writeFile(...args)
  })
  const setting = updateConfig("mode", "new", 2)
  await started.promise
  const host = buildStorageHost(<T>() => seal.promise as Promise<T>)
  const secret = host.secretSet("demo", "key", "synthetic")
  const stop = flushChildStorage(true)
  try {
    await new Promise(resolve => { setImmediate(resolve) })
    seal.resolve("00")
    await secret
    globalUpdate("demo", "k", "last")
  } finally {
    gate.resolve(undefined)
    setWorkspaceFolderMirror(null)
  }
  expect(await stop).toBe(true)
  await setting
  expect(await readFile(join(dir, "global-state.json"), "utf8")).toContain("last")
  expect(await readFile(join(dir, "secrets.json"), "utf8")).toContain("dpapi:00")
})

it("waits for a producer even when every file was clean at the start", async () => {
  const dir = await open()
  const seal = deferred<string>()
  const host = buildStorageHost(<T>() => seal.promise as Promise<T>)
  const secret = host.secretSet("demo", "key", "synthetic")
  const finished = vi.fn()
  const stop = flushChildStorage(true).then(finished)
  try {
    await new Promise(resolve => { setImmediate(resolve) })
    expect(finished).not.toHaveBeenCalled()
  } finally {
    seal.resolve("11")
    setWorkspaceFolderMirror(null)
    await Promise.all([secret, stop])
  }
  expect(finished).toHaveBeenCalledWith(true)
  expect(await readFile(join(dir, "secrets.json"), "utf8")).toContain("dpapi:11")
})
