import type * as Promises from "node:fs/promises"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { initConfig, updateConfig } from "../services/config.js"
import { globalUpdate, initStorage, secretGet } from "../services/storage.js"
import { setWorkspaceFolderMirror } from "../services/workspace.js"
import { deferred, testDirectories } from "../test-directories.js"
import { buildStorageHost } from "./child-proxies.js"
import { flushChildStorage } from "./flush-storage.js"

vi.mock("node:fs/promises", { spy: true })
const fs = await vi.importActual<typeof Promises>("node:fs/promises")
const tmp = testDirectories()

function open() {
  const dir = tmp()
  setWorkspaceFolderMirror(dir)
  initStorage(dir)
  initConfig(dir)
  return dir
}

it("serializes updates through two spellings of one settings path", async () => {
  const dir = open()
  try {
    const first = updateConfig("one", 1, 2)
    setWorkspaceFolderMirror(process.platform === "win32" ? dir.toUpperCase() : `${dir}/.`)
    await Promise.all([first, updateConfig("two", 2, 2)])
    expect(JSON.parse(await readFile(join(dir, ".vscode", "settings.json"), "utf8"))).toEqual({ one: 1, two: 2 })
  } finally { setWorkspaceFolderMirror(null) }
})

it("retains a refused update in the close result even if the next one succeeds", async () => {
  open()
  try {
    vi.mocked(writeFile).mockRejectedValueOnce(new Error("disk full"))
    const first = expect(updateConfig("one", 1, 2)).rejects.toThrow("disk full")
    const next = updateConfig("two", 2, 2)
    expect(await flushChildStorage(true)).toBe(false)
    await Promise.all([first, next])
  } finally { setWorkspaceFolderMirror(null) }
})

it("rechecks all writers after a late secret and global update during close", async () => {
  const dir = open()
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

it.each(["delete", "replace"])("keeps the last request when seals finish out of order (%s)", async mode => {
  const dir = open()
  const slow = deferred<string>()
  const host = buildStorageHost(<T>(_method: string, value: unknown) =>
    (value === "older" ? slow.promise : Promise.resolve(value === "seed" ? "00" : "22")) as Promise<T>)
  const changed = vi.fn()
  const unsubscribe = host.onSecretChange("demo", changed)
  try {
    await host.secretSet("demo", "key", "seed")
    const first = host.secretSet("demo", "key", "older")
    const other = host.secretSet("other", "key", "older")
    const sibling = host.secretSet("demo", "another", "older")
    if (mode === "delete") host.secretDelete("demo", "key")
    else await host.secretSet("demo", "key", "newer")
    const close = flushChildStorage(true)
    slow.resolve("11")
    await Promise.all([first, other, sibling])
    expect(await close).toBe(true)
    expect(changed.mock.calls).toEqual([["key"], ["key"], ["another"]])
    initStorage(dir)
    expect(secretGet("demo", "key")).toBe(mode === "delete" ? undefined : "dpapi:22")
    expect(secretGet("other", "key")).toBe("dpapi:11")
    expect(secretGet("demo", "another")).toBe("dpapi:11")
  } finally {
    slow.resolve("11")
    unsubscribe()
    setWorkspaceFolderMirror(null)
  }
})

it("keeps a newer store started synchronously by a change listener", async () => {
  const dir = open()
  const last = deferred<string>()
  const host = buildStorageHost(<T>(_method: string, value: unknown) =>
    (value === "last" ? last.promise : Promise.resolve("11")) as Promise<T>)
  let nested: Promise<void> | undefined
  const unsubscribe = host.onSecretChange("demo", key => {
    unsubscribe()
    nested = host.secretSet("demo", key, "last")
  })
  try {
    await host.secretSet("demo", "key", "first")
    const close = flushChildStorage(true)
    last.resolve("22")
    expect(await close).toBe(true)
    initStorage(dir)
    expect(secretGet("demo", "key")).toBe("dpapi:22")
  } finally {
    unsubscribe()
    last.resolve("22")
    await nested
    setWorkspaceFolderMirror(null)
  }
})

it("can close after deleting a key even if its obsolete relay never answers", async () => {
  const dir = open()
  const slow = deferred<string>()
  const host = buildStorageHost(<T>() => slow.promise as Promise<T>)
  const first = host.secretSet("demo", "key", "older")
  host.secretDelete("demo", "key")
  try {
    expect(await flushChildStorage(true)).toBe(true)
    expect(JSON.parse(await readFile(join(dir, "secrets.json"), "utf8"))).toEqual({ byExt: { demo: {} } })
  } finally {
    slow.resolve("11")
    await first
    setWorkspaceFolderMirror(null)
  }
  expect(secretGet("demo", "key")).toBeUndefined()
})

it("answers a live flush with the updates made before it, while others go on", async () => {
  const dir = open()
  const seal = deferred<string>()
  const host = buildStorageHost(<T>() => seal.promise as Promise<T>)
  let writes = 0
  vi.mocked(writeFile).mockImplementation(async (...args) => {
    await fs.writeFile(...args)
    if (++writes < 60) globalUpdate("busy", "n", writes)
  })
  try {
    globalUpdate("demo", "k", "before")
    const secret = host.secretSet("demo", "key", "synthetic")
    const flushed = flushChildStorage()
    seal.resolve("33")
    expect(await flushed).toBe(true)
    await secret
    expect(writes).toBeLessThan(12)
    expect(await readFile(join(dir, "global-state.json"), "utf8")).toContain("before")
    expect(await readFile(join(dir, "secrets.json"), "utf8")).toContain("dpapi:33")
  } finally {
    vi.mocked(writeFile).mockImplementation(fs.writeFile)
    setWorkspaceFolderMirror(null)
    await flushChildStorage(true)
  }
})

it("waits for a producer even when every file was clean at the start", async () => {
  const dir = open()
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
