import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync } from "node:fs"
import { link, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { JsonStore } from "./json-store.js"
import { testDirectories } from "./test-directories.js"

vi.mock("node:fs/promises", { spy: true })

const tmp = testDirectories()
const fs = await vi.importActual<{ writeFile: typeof writeFile; rename: typeof rename; link: typeof link }>("node:fs/promises")
let dir: string
let path: string
let store: JsonStore<{ revision: number }>
const read = () => (JSON.parse(readFileSync(path, "utf8")) as { revision: number }).revision

beforeEach(() => {
  vi.useFakeTimers()
  dir = tmp()
  path = join(dir, "sessions.json")
  store = new JsonStore(dir, "sessions", { revision: 0 })
})
afterEach(() => {
  JsonStore.flushAllSync()
  vi.useRealTimers()
  vi.clearAllMocks()
})

function barrier() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

it("publishes a snapshot on exit even when the debounced write has already started", async () => {
  const gate = barrier()
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await gate.wait
    await fs.writeFile(...args)
  })
  store.set({ revision: 1 })
  vi.advanceTimersByTime(200)
  expect(writeFile).toHaveBeenCalledTimes(1)
  JsonStore.flushAllSync()
  const published = existsSync(path)
  gate.release()
  await vi.waitFor(() => { expect(readdirSync(dir)).toEqual(["sessions.json"]); })
  expect(published).toBe(true)
  expect(read()).toBe(1)
})

it("an older write cannot replace the forced snapshot after a second edit", async () => {
  const gate = barrier()
  const finished = barrier()
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await gate.wait
    await fs.writeFile(...args)
    finished.release()
  })
  store.set({ revision: 1 })
  vi.advanceTimersByTime(200)
  store.set({ revision: 2 })
  JsonStore.flushAllSync()
  expect(read()).toBe(2)
  gate.release()
  await finished.wait
  await vi.waitFor(() => { expect(readdirSync(dir)).toEqual(["sessions.json"]); })
  expect(read()).toBe(2)
})

it("a queued rename cannot publish stale bytes after a forced save", async () => {
  const gate = barrier()
  const entered = barrier()
  const finished = barrier()
  vi.mocked(rename).mockImplementationOnce(async (...args) => {
    entered.release()
    await gate.wait
    try { await fs.rename(...args) } finally { finished.release() }
  })
  store.set({ revision: 1 })
  vi.advanceTimersByTime(200)
  await entered.wait
  store.set({ revision: 2 })
  JsonStore.flushAllSync()
  gate.release()
  await finished.wait
  await vi.advanceTimersByTimeAsync(0)
  expect(read()).toBe(2)
  expect(vi.getTimerCount()).toBe(0)
  expect(readdirSync(dir)).toEqual(["sessions.json"])
})

it("reports a failed forced save, still flushes other stores and permits retry without another set", () => {
  const other = new JsonStore(dir, "workspace", { revision: 0 })
  mkdirSync(path)
  store.set({ revision: 1 })
  other.set({ revision: 2 })
  const result = JsonStore.flushAllSync()
  rmdirSync(path)
  expect(readFileSync(join(dir, "workspace.json"), "utf8")).toContain('"revision": 2')
  expect(readdirSync(dir)).toEqual(["workspace.json"])
  expect(result).toBe(false)
  expect(JsonStore.flushAllSync()).toBe(true)
  expect(read()).toBe(1)
})

it("preserves a new edit made before the superseded write returns", async () => {
  const gate = barrier()
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await gate.wait
    await fs.writeFile(...args)
  })
  store.set({ revision: 1 })
  vi.advanceTimersByTime(200)
  JsonStore.flushAllSync()
  store.set({ revision: 2 })
  expect(vi.getTimerCount()).toBe(0)
  gate.release()
  await vi.waitFor(() => { expect(read()).toBe(2); })
  expect(writeFile).toHaveBeenCalledTimes(2)
})

it("backs off persistent disk failures and resumes normal latency after recovery", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  vi.mocked(writeFile).mockRejectedValue(new Error("test disk full"))
  try {
    store.set({ revision: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(writeFile).toHaveBeenCalledTimes(6)
    expect(warn).toHaveBeenCalledTimes(6)
    expect(vi.getTimerCount()).toBe(1)
    vi.mocked(writeFile).mockRestore()
    await vi.advanceTimersByTimeAsync(3000)
    await vi.waitFor(() => { expect(read()).toBe(1) })
    store.set({ revision: 2 })
    await vi.advanceTimersByTimeAsync(200)
    await vi.waitFor(() => { expect(read()).toBe(2) })
  } finally {
    vi.mocked(writeFile).mockRestore()
    warn.mockRestore()
  }
})

it("flushes the real host store when Node exits in the same timer phase as the write", () => {
  // Both callbacks are ready together. The async write cannot complete its
  // promise until control returns to the I/O phase, after process.exit here.
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { JsonStore } = require("./src/kamin-host/json-store.ts")
    const store = new JsonStore(process.argv[1], "sessions", {})
    store.set({ revision: 99, layout: "x".repeat(512 * 1024) })
    setTimeout(() => process.exit(0), 200)
  `, dir], { timeout: 4000 })
  expect(read()).toBe(99)
})

it("coalesces a burst, cancels its timer after a forced save and accepts later edits", async () => {
  for (let revision = 1; revision <= 500; revision++) store.set({ revision })
  expect(vi.getTimerCount()).toBe(1)
  expect(writeFile).not.toHaveBeenCalled()
  JsonStore.flushAllSync()
  expect(vi.getTimerCount()).toBe(0)
  expect(read()).toBe(500)
  store.set({ revision: 501 })
  vi.advanceTimersByTime(200)
  await vi.waitFor(() => { expect(read()).toBe(501); })
  expect(writeFile).toHaveBeenCalledTimes(1)
})

it("a blocked backup cannot stall edits or let a concurrent close pass a newer revision", async () => {
  store.set({ revision: 1 })
  expect(await JsonStore.flushAll()).toBe(true)
  const entered = barrier()
  const gate = barrier()
  vi.mocked(link).mockImplementationOnce(async (...args) => {
    entered.release()
    await gate.wait
    await fs.link(...args)
  })
  store.set({ revision: 2 })
  vi.advanceTimersByTime(200)
  await entered.wait
  let answered = false
  const first = JsonStore.flushAll().then(saved => { answered = true; return saved })
  const other = new JsonStore(dir, "app-prefs", { revision: 0 })
  other.set({ revision: 4 })
  const second = JsonStore.flushAll()
  store.set({ revision: 3 })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(answered).toBe(false)
  expect(store.get().revision).toBe(3)
  expect(read()).toBe(1)
  gate.release()
  expect(await Promise.all([first, second])).toEqual([true, true])
  expect(read()).toBe(3)
  expect(JSON.parse(readFileSync(`${path}.previous`, "utf8"))).toEqual({ revision: 2 })
  expect(new JsonStore(dir, "app-prefs", { revision: 0 }).get().revision).toBe(4)
})

it("confirms what was there although new edits never stop", async () => {
  const other = new JsonStore(dir, "app-prefs", { revision: 0 })
  let writes = 0
  vi.mocked(writeFile).mockImplementation(async (...args) => {
    await fs.writeFile(...args)
    // Somebody edits both files during every write of either.
    if (++writes < 60) for (const it of [store, other]) it.set({ revision: it.get().revision + 1 })
  })
  try {
    store.set({ revision: 1 })
    expect(await JsonStore.flushAll()).toBe(true)
    expect(read()).toBeGreaterThanOrEqual(1)
    expect(writes).toBeLessThanOrEqual(4)
  } finally { vi.mocked(writeFile).mockImplementation(fs.writeFile) }
  // The last drain of the process still takes everything.
  expect(await JsonStore.flushAll(true)).toBe(true)
  expect(read()).toBe(store.get().revision)
})

it("fails a drain on disk error and retries the same edit without a new set", async () => {
  vi.mocked(writeFile).mockRejectedValueOnce(new Error("disk full"))
  store.set({ revision: 1 })
  expect(await JsonStore.flushAll()).toBe(false)
  expect(store.get().revision).toBe(1)
  expect(await JsonStore.flushAll()).toBe(true)
  expect(read()).toBe(1)
})

it("refuses a live barrier as soon as one store fails while another is blocked", async () => {
  const gate = barrier()
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await gate.wait
    await fs.writeFile(...args)
  }).mockRejectedValueOnce(new Error("disk full"))
  store.set({ revision: 1 })
  const other = new JsonStore(dir, "app-prefs", { revision: 0 })
  other.set({ revision: 2 })
  try {
    expect(await JsonStore.flushAll()).toBe(false)
    expect(existsSync(path)).toBe(false)
  } finally {
    gate.release()
    expect(await JsonStore.flushAll()).toBe(true)
  }
  expect(read()).toBe(1)
})

it("retries the newest snapshot while closing, including a joined live write", async () => {
  vi.resetModules()
  const { JsonStore: ClosingStore } = await import("./json-store.js")
  const closing = new ClosingStore(dir, "sessions", { revision: 0 })
  const gate = barrier()
  const writer = vi.mocked(writeFile).mockImplementationOnce(async () => {
    await gate.wait
    throw new Error("first refusal")
  }).mockRejectedValueOnce(new Error("second refusal"))
  closing.set({ revision: 1 })
  vi.advanceTimersByTime(200)
  ClosingStore.startClosing(7_500)
  const result = ClosingStore.flushAll(true)
  gate.release()
  await vi.advanceTimersByTimeAsync(50)
  closing.set({ revision: 2 })
  expect(writer).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(100)
  closing.set({ revision: 3 })
  await vi.advanceTimersByTimeAsync(100)
  expect(await result).toBe(true)
  expect(writer.mock.calls.map(call => call[1])).toEqual([1, 2, 3].map(revision => JSON.stringify({ revision })))
  expect(read()).toBe(3)
})
