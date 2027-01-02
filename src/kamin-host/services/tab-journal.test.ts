//! При аварийном выходе следующему процессу доступны только байты на диске.
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { JsonStore } from "../json-store.js"
import { testDirectories } from "../test-directories.js"
import { loadSessions, type Persisted } from "./seed-sessions.js"
import * as sessions from "./sessions.js"

const tmp = testDirectories()
const row = (id: string) => ({ id, projectId: "p", name: id, createdAt: 1, lastOpened: 1, open: true })
function boot(count = 2) {
  const dir = tmp()
  const base = join(dir, "sessions.json")
  const log = join(dir, "sessions.tabs")
  const original = JSON.stringify({
    projects: [{ id: "p", createdAt: 1, folderPath: null }],
    sessions: Array.from({ length: count }, (_, i) => row(String(i))),
    activeSessionId: "0", bridgeImported: true,
  })
  writeFileSync(base, original)
  sessions.initSessions(dir, vi.fn())
  return { dir, base, log, original }
}
afterEach(async () => {
  vi.useRealTimers()
  expect(await JsonStore.flushAll()).toBe(true)
})

const saved = async (log: string, lines = 1) => {
  await vi.waitFor(() => { expect(readFileSync(log, "utf8").split("\n")).toHaveLength(lines + 1); })
}

it.each([2, 1500])("journals a numbered switch without replacing the %i-row legacy file", async count => {
  const { dir, base, log, original } = boot(count)
  const select = sessions.strip(() => sessions.setActiveSession("1", "active-only", "open", 1))
  const receipt = select({ strip: "test", order: 1 })
  sessions.updateSession("1", { metadata: { bridgeShowing: false } })
  sessions.updateSession("1", { metadata: { bridgeWorking: true, bridgeStatus: "connected" } })
  sessions.updateSession("1", { metadata: { bridgeShowing: true } })
  expect(sessions.getActiveSession()?.metadata?.bridgeShowing).toBe(true)
  await saved(log)
  expect(readFileSync(log).length).toBeLessThan(400)
  expect(readFileSync(base, "utf8")).toBe(original)
  expect(loadSessions(dir).get()).toMatchObject({ activeSessionId: "1", activeRevision: 1, stripReceipt: receipt })
})

it("does not replace the file when a switch repeats what the chat already has", async () => {
  const { dir, base, log } = boot()
  const layout = { sidebar: { open: true, width: 290 }, panels: ["chat", "tools"] }
  const metadata = { bridge: { conversationId: "c" }, bridgePermissionSelection: null }
  sessions.setSessionState("1", { layout } as never)
  sessions.updateSession("1", { name: "one", metadata })
  expect(await JsonStore.flushAll()).toBe(true)
  const full = readFileSync(base, "utf8")
  expect(JSON.parse(full)).toMatchObject({ sessions: [{}, { name: "one", layout, metadata }] })

  sessions.setActiveSession("1")
  sessions.setSessionState("1", structuredClone({ layout }) as never)
  sessions.updateSession("1", { name: "one" })
  sessions.updateSession("1", { metadata: { ...structuredClone(metadata), bridgeShowing: true } })
  await saved(log)
  expect(readFileSync(base, "utf8")).toBe(full)

  sessions.updateSession("1", { metadata: { bridge: { conversationId: "d" } } })
  await vi.waitFor(() => { expect(readFileSync(base, "utf8")).toContain("\"d\"") })
  expect(loadSessions(dir).get().activeSessionId).toBe("1")
})

it("keeps the previous complete close through every cut of the reopen", async () => {
  const { log, original } = boot()
  sessions.deactivateSession("0")
  await saved(log)
  const start = readFileSync(log).length
  sessions.setActiveSession("0")
  await saved(log, 2)
  const bytes = readFileSync(log)
  const { TabJournal } = await import("./tab-journal.js")
  const dir = tmp()
  for (let i = start; i <= bytes.length; i++) {
    writeFileSync(join(dir, "sessions.tabs"), bytes.subarray(0, i))
    const state = JSON.parse(original) as Persisted
    new TabJournal(dir).load(state, Buffer.from(original))
    expect(state.activeSessionId).toBe(i === bytes.length ? "0" : "1")
    expect(state.sessions[0]?.open).toBe(i === bytes.length)
    expect(state.sessions.map(s => s.id)).toEqual(["0", "1"])
  }
})

it("ignores pre-rollback edits after a 1.1.13 writer changes the file", async () => {
  const { base, log, original } = boot()
  sessions.setActiveSession("1")
  await saved(log)
  const dir = tmp()
  writeFileSync(join(dir, "sessions.json"), original.replace('"name":"0"', '"name":"older"'))
  writeFileSync(join(dir, "sessions.tabs"), readFileSync(log))
  const restored = loadSessions(dir).get()
  expect(restored.activeSessionId).toBe("0")
  expect(restored.sessions[0]?.name).toBe("older")
  expect(readFileSync(base, "utf8")).toBe(original)
})

it("folds pending selections into a rename and into the explicit save barrier", async () => {
  const { base, log } = boot()
  sessions.setActiveSession("1")
  await saved(log)
  sessions.renameSession("0", "new")
  sessions.setSessionPinned("1", true)
  sessions.moveSessionBefore("1", "0")
  await vi.waitFor(() => { expect(existsSync(log)).toBe(false); })
  expect(JSON.parse(readFileSync(base, "utf8"))).toMatchObject({
    sessions: [{ id: "1", pinned: true }, { id: "0", name: "new" }], activeSessionId: "1",
  })
  sessions.deactivateSession("1")
  expect(await JsonStore.flushAll()).toBe(true)
  expect(JSON.parse(readFileSync(base, "utf8"))).toMatchObject({ activeSessionId: "0" })
})

it("does not treat an inaccessible journal as empty", async () => {
  const { dir, log, base, original } = boot()
  mkdirSync(log)
  const store = loadSessions(dir)
  expect(store.available).toBe(false)
  expect(() => store.get()).toThrow(/STORE_UNAVAILABLE/)
  rmdirSync(log)
  await store.whenAvailable()
  expect(store.get().activeSessionId).toBe("0")
  expect(readFileSync(base, "utf8")).toBe(original)
})

it("falls back to an atomic full save when the append is refused", async () => {
  const { base, log } = boot()
  mkdirSync(log)
  sessions.setActiveSession("1")
  await vi.waitFor(() => { expect(JSON.parse(readFileSync(base, "utf8"))).toMatchObject({ activeSessionId: "1" }); },
    { timeout: 3000 })
})

it("compacts a quiet journal without waiting for shutdown", async () => {
  const { base, log } = boot()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  sessions.setActiveSession("1")
  await vi.advanceTimersByTimeAsync(200)
  await vi.waitFor(() => { expect(vi.getTimerCount()).toBeGreaterThan(0); })
  expect(existsSync(log)).toBe(true)
  await vi.advanceTimersByTimeAsync(61_000)
  vi.useRealTimers()
  await vi.waitFor(() => { expect(JSON.parse(readFileSync(base, "utf8"))).toMatchObject({ activeSessionId: "1" }); })
})
