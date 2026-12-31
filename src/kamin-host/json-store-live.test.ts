// A save while the program goes on: it answers for what was there, and always answers.
import { readFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import type * as Promises from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { JsonStore } from "./json-store.js"
import { testDirectories } from "./test-directories.js"

vi.mock("node:fs/promises", { spy: true })

const tmp = testDirectories()
const fs = await vi.importActual<typeof Promises>("node:fs/promises")
let dir: string
let store: JsonStore<{ revision: number }>
const read = () => (JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8")) as { revision: number }).revision

beforeEach(() => {
  dir = tmp()
  store = new JsonStore(dir, "sessions", { revision: 0 })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(writeFile).mockImplementation(fs.writeFile)
  await JsonStore.flushAll(true)
  vi.mocked(writeFile).mockClear()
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

it("answers no when the disk refuses, and writes the same edit once it does not", async () => {
  vi.mocked(writeFile).mockRejectedValue(new Error("access denied"))
  store.set({ revision: 1 })
  for (let asked = 0; asked < 3; asked++) expect(await JsonStore.flushAll()).toBe(false)
  expect(vi.mocked(writeFile).mock.calls.length).toBeLessThanOrEqual(3)
  vi.mocked(writeFile).mockImplementation(fs.writeFile)
  expect(await JsonStore.flushAll()).toBe(true)
  expect(read()).toBe(1)
})

it("answers no when a write does not even start", async () => {
  store.set({ revision: 1 })
  // An answer without end would stop the whole host, and this test with it.
  let asked = 0
  vi.spyOn(store as unknown as { flush: () => Promise<void> }, "flush").mockImplementation(async () => {
    if (++asked > 50) throw new Error("asked without end")
    await Promise.resolve()
  })
  expect(await JsonStore.flushAll()).toBe(false)
  expect(asked).toBe(1)
})

it("takes an edit made just as the write before it ends", async () => {
  store.set({ revision: 1 })
  const first = JsonStore.flushAll().then(() => { store.set({ revision: 2 }) })
  await first
  expect(await JsonStore.flushAll()).toBe(true)
  expect(read()).toBe(2)
})
