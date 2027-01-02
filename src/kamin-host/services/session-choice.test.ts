import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import * as sessions from "./sessions.js"

const tmp = testDirectories()

let dir: string
let prevAppData: string | undefined
const bc = vi.fn()

beforeEach(() => {
  dir = tmp()
  // importBridgeSessions() reads $APPDATA (a GLOBAL path, not the injected
  // dataDir) to migrate a real Electron Bridge install's sessions. On a dev
  // machine that seeds dozens of real sessions and breaks the clean-slate
  // assertions (this suite passed only on a bare CI box with no such config).
  // Point APPDATA at the empty temp dir so the import finds nothing.
  prevAppData = process.env.APPDATA
  process.env.APPDATA = dir
  bc.mockClear()
  sessions.initSessions(dir, bc)
})
afterEach(() => {
  if (prevAppData === undefined) delete process.env.APPDATA
  else process.env.APPDATA = prevAppData
  vi.restoreAllMocks()
})

it("can acknowledge only the active id while broadcasting one changed row", () => {
  const a = sessions.newSession()
  sessions.newSession()
  bc.mockClear()
  expect(sessions.setActiveSession(a.id, "active-only")).toEqual({ activeSessionId: a.id })
  expect(bc).toHaveBeenCalledWith("kamin:sessions:changed", expect.objectContaining({
    delta: expect.objectContaining({ id: a.id, row: sessions.getActiveSession() }) as unknown,
  }))
  expect(sessions.setActiveSession("missing", "active-only")).toEqual({ activeSessionId: a.id })
  expect(sessions.setActiveSession(a.id)).toEqual(sessions.listSessions())
  expect(bc).toHaveBeenCalledTimes(1)
  expect(sessions.setActiveSession(null, "active-only")).toEqual({ activeSessionId: null })
})

// Retry of a switch the chat never confirmed: selecting the active session
// again was a no-op, so nothing told the chat's owner to report again.
it("announces the active session again only when asked to", () => {
  const a = sessions.newSession()
  sessions.setActiveSession(a.id)
  const onActive = vi.fn()
  const off = sessions.onActiveSessionChange(onActive)
  expect(sessions.setActiveSession(a.id, "active-only")).toEqual({ activeSessionId: a.id })
  expect(onActive).not.toHaveBeenCalled()
  expect(sessions.setActiveSession(a.id, "active-only", "again")).toEqual({ activeSessionId: a.id })
  expect(onActive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: a.id }))
  off.dispose()
})

it("keeps the shell choice on the activation alone, including a retry", () => {
  const a = sessions.newSession()
  const b = sessions.newSession()
  const onActive = vi.fn()
  const off = sessions.onActiveSessionChange(onActive)
  for (const [id, choice] of [[a.id, 1], [b.id, 2], [a.id, 3], [a.id, 4]] as const) {
    sessions.setActiveSession(id, "active-only", "again", choice)
    expect(onActive).toHaveBeenLastCalledWith(expect.objectContaining({ id, shellChoice: choice }))
    expect(bc).toHaveBeenLastCalledWith("kamin:sessions:changed", expect.objectContaining({ activeSessionId: id, shellChoice: choice }))
    expect(sessions.listSessions()).not.toHaveProperty("shellChoice")
    expect(sessions.getActiveSession()).not.toHaveProperty("shellChoice")
  }
  off.dispose()
})

it("orders creation, deletion, closing and reopening after the last click, even with no recipient", () => {
  const a = sessions.newSession()
  const b = sessions.newSession()
  const heard = vi.fn()
  const off = sessions.onActiveSessionChange(heard)
  try {
    sessions.setActiveSession(a.id, "active-only", "again", 30)
    const c = sessions.newNoFolderSession()
    expect(heard).toHaveBeenLastCalledWith(expect.objectContaining({ id: c.id, shellThrough: 30 }))
    sessions.deleteSession(c.id)
    const active = sessions.getActiveSession()
    expect(active).toBeTruthy()
    expect(heard).toHaveBeenLastCalledWith(expect.objectContaining({ id: active?.id, shellThrough: 30 }))
    sessions.closeUnpinned()
    sessions.setActiveSession(b.id, "active-only", "again", 31)
    expect(heard).toHaveBeenLastCalledWith(null)
    sessions.setActiveSession(a.id)
    expect(heard).toHaveBeenLastCalledWith(expect.objectContaining({ id: a.id, shellThrough: 31 }))
    expect(sessions.getActiveSession()).not.toHaveProperty("shellThrough")
  } finally {
    off.dispose()
  }
})

it("a late choice or retry cannot reopen a closed chat or advance the decision", () => {
  const b = sessions.newSession()
  const a = sessions.newSession()
  const { activeRevision } = sessions.deactivateSession(a.id)
  sessions.renameSession(b.id, "Still B")
  for (const operation of [null, "again"]) {
    expect(sessions.setActiveSession(a.id, "active-only", operation, 1))
      .toEqual({ activeSessionId: b.id, activeRevision })
    expect(sessions.listSessions().sessions.find(row => row.id === a.id)?.open).toBe(false)
  }
  expect(sessions.setActiveSession(a.id, "active-only", "open", 2))
    .toEqual({ activeSessionId: a.id, activeRevision: (activeRevision ?? 0) + 1 })
})

it("remembers a creation across a lost reply and a new host without opening a second tab", async () => {
  const { JsonStore } = await import("../json-store.js")
  const create = sessions.strip(sessions.newNoFolderSession)
  const first = { strip: "one-window", order: 1 }
  const reply = create(first)
  const id = sessions.getActiveSession()?.id
  if (!id) throw new Error("No session after creation")
  expect(reply).toMatchObject({ activeSessionId: id })
  await JsonStore.flushAll()
  sessions.initSessions(dir, bc)
  expect(create(first)).toEqual(reply)
  expect(sessions.listSessions().sessions.map(s => s.id)).toEqual([id])
  const close = sessions.strip(() => sessions.deactivateSession(id))
  const second = { ...first, order: 2 }
  const closed = close(second)
  expect(closed).toMatchObject({ activeSessionId: null })
  expect(close(second)).toEqual(closed)
  expect(() => create(first)).toThrow(/superseded/)
  expect(sessions.listSessions().sessions[0]?.open).toBe(false)
  expect(create({ strip: "next-window", order: 1 })).not.toEqual(reply)
})
