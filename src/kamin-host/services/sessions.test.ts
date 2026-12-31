// Projects/Sessions service: CRUD, active-session fallback, persistence-backed
// state, the two notification surfaces (broadcast + in-process bus).
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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

describe("sessions service", () => {
  it("newSessionInFolder creates a project + session, sets it active, broadcasts", () => {
    const s = sessions.newSessionInFolder("C:\\proj\\a")
    const snap = sessions.listSessions()
    expect(snap.projects).toHaveLength(1)
    expect(snap.sessions).toHaveLength(1)
    expect(snap.activeSessionId).toBe(s.id)
    expect(bc).toHaveBeenCalledWith("kamin:sessions:changed", expect.objectContaining({ activeSessionId: s.id }))
    expect(sessions.getActiveProjectFolder()).toBe("C:\\proj\\a")
  })

  it("newSessionInFolder dedupes the project but always adds a new session", () => {
    sessions.newSessionInFolder("C:\\proj\\a")
    const again = sessions.newSessionInFolder("C:\\proj\\a")
    const snap = sessions.listSessions()
    expect(snap.projects).toHaveLength(1) // same folder → one project
    expect(snap.sessions).toHaveLength(2) // but a fresh session each time
    expect(snap.activeSessionId).toBe(again.id)
  })

  it("newSession adds under the active project and activates it", () => {
    sessions.newSessionInFolder("C:\\proj\\a")
    const s2 = sessions.newSession()
    const snap = sessions.listSessions()
    expect(snap.sessions).toHaveLength(2)
    expect(snap.activeSessionId).toBe(s2.id)
    expect(snap.sessions.every((s) => s.projectId === snap.projects[0]?.id)).toBe(true)
  })

  it("newSession with no project creates a 'No folder' bucket", () => {
    const s = sessions.newSession()
    const snap = sessions.listSessions()
    expect(snap.projects).toHaveLength(1)
    expect(snap.projects[0]?.folderPath).toBeNull()
    expect(snap.activeSessionId).toBe(s.id)
    expect(sessions.getActiveProjectFolder()).toBeNull()
  })

  it("rename / setColor / setPinned mutate the session", () => {
    const s = sessions.newSession(undefined, "First")
    sessions.renameSession(s.id, "Renamed")
    sessions.setSessionColor(s.id, "#f38ba8")
    sessions.setSessionPinned(s.id, true)
    const got = sessions.listSessions().sessions.find((x) => x.id === s.id)
    expect(got).toMatchObject({ name: "Renamed", color: "#f38ba8", pinned: true })
    expect(sessions.updateSession(s.id, { pinned: false })).toMatchObject({ name: "Renamed", pinned: false })
    expect(sessions.updateSession(s.id, { pinned: true })).toMatchObject({ name: "Renamed", pinned: true })
  })

  it("deleting the active session falls back to another in the same project", () => {
    sessions.newSessionInFolder("C:\\proj\\a")
    const s2 = sessions.newSession()
    sessions.deleteSession(s2.id) // s2 was active
    const snap = sessions.listSessions()
    expect(snap.sessions).toHaveLength(1)
    expect(snap.activeSessionId).toBe(snap.sessions[0]?.id)
  })

  it("prefers an open sibling over both an earlier project and a closed sibling", () => {
    sessions.newNoFolderSession()
    const closed = sessions.newSessionInFolder("C:\\proj\\a")
    const sibling = sessions.newSession()
    const active = sessions.newSession()
    sessions.deactivateSession(closed.id)
    expect(sessions.deleteSession(active.id).activeSessionId).toBe(sibling.id)
  })

  it.each(["session", "project", "unpinned"])("removing the active %s skips closed pins in the published selection", kind => {
    const closed = sessions.newNoFolderSession()
    sessions.setSessionPinned(closed.id, true)
    sessions.deactivateSession(closed.id)
    const other = sessions.newSessionInFolder("C:\\proj\\b")
    sessions.setSessionPinned(other.id, true)
    const active = sessions.newSessionInFolder("C:\\proj\\a")
    const onActive = vi.fn()
    const sub = sessions.onActiveSessionChange(onActive)
    try {
      bc.mockClear()
      const snap = kind === "session" ? sessions.deleteSession(active.id)
        : kind === "project" ? sessions.deleteProject(active.projectId) : sessions.closeUnpinned()
      expect(snap.activeSessionId).toBe(other.id)
      expect(bc).toHaveBeenCalledExactlyOnceWith("kamin:sessions:changed", snap)
      expect(onActive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: other.id, open: true }))
      expect(sessions.deleteSession(other.id).activeSessionId).toBeNull()
      expect(onActive).toHaveBeenLastCalledWith(null)
      sessions.updateSession(closed.id, { metadata: { bridgeStatus: "connected" } })
      expect(sessions.getActiveSession()).toBeNull()
      expect(sessions.listSessions().sessions.find(row => row.id === closed.id)?.open).toBe(false)
    } finally {
      sub.dispose()
    }
  })

  it("deleting the last open project leaves the other project's closed chats alone", () => {
    const closed = sessions.newNoFolderSession()
    const active = sessions.newSessionInFolder("C:\\proj\\a")
    sessions.deactivateSession(closed.id)
    expect(sessions.deleteProject(active.projectId).activeSessionId).toBeNull()
    expect(sessions.closeUnpinned().activeSessionId).toBeNull()
  })

  it("fires the in-process buses (onSessionsChange + onActiveSessionChange)", () => {
    const onChange = vi.fn()
    const onActive = vi.fn()
    sessions.onSessionsChange(onChange)
    sessions.onActiveSessionChange(onActive)
    const s = sessions.newSession()
    expect(onChange).toHaveBeenCalled()
    expect(onActive).toHaveBeenCalledWith(expect.objectContaining({ id: s.id }))
  })

  it("new sessions are open; deactivate frees them and reassigns active", () => {
    const s1 = sessions.newSessionInFolder("C:\\proj\\a")
    const s2 = sessions.newSession()
    expect(sessions.listSessions().sessions.every((s) => s.open)).toBe(true)
    sessions.deactivateSession(s2.id) // s2 was active
    const snap = sessions.listSessions()
    expect(snap.sessions.find((s) => s.id === s2.id)?.open).toBe(false)
    expect(snap.activeSessionId).toBe(s1.id) // fell back to the other open session
  })

  it("boot reconcile: a restored active session left open:false is re-opened (active ⟹ open)", () => {
    // A prior run / older build persisted `activeSessionId` pointing at a session
    // saved open:false — the "all inactive but a live chat on screen" state.
    const bootDir = tmp()
    process.env.APPDATA = bootDir // keep the Electron-Bridge import empty
    writeFileSync(join(bootDir, "sessions.json"), JSON.stringify({
      projects: [{ id: "p1", name: "No folder", folderPath: null, createdAt: 1 }],
      sessions: [{ id: "s1", name: "Deep analysis", projectId: "p1", open: false, lastOpened: 1, createdAt: 1 }],
      activeSessionId: "s1",
    }))
    sessions.initSessions(bootDir, bc)
    const snap = sessions.listSessions()
    expect(snap.activeSessionId).toBe("s1")
    expect(snap.sessions.find((s) => s.id === "s1")?.open).toBe(true)
  })

  it("discards previous connection and activity on boot, including sleeping sessions", () => {
    const bootDir = tmp()
    const choices = { bridge: { engine: "antigravity", conversationId: "c" }, bridgeModel: "gemini-4-carbon-high", bridgeEffort: "high" }
    const rows = ["active", "background", "sleeping"].map(id => ({
      id, projectId: "p", name: id, open: id !== "sleeping", pinned: true,
      metadata: { ...choices, bridgeWorking: true, bridgeStatus: "error", bridgeProblem: "Signed out", bridgeAsks: true },
    }))
    writeFileSync(join(bootDir, "sessions.json"), JSON.stringify({
      projects: [{ id: "p", name: "Project", folderPath: null }], sessions: rows,
      activeSessionId: "active", bridgeImported: true,
    }))
    sessions.initSessions(bootDir, bc)
    expect(sessions.listSessions().sessions).toEqual(rows.map(row => ({ ...row, metadata: choices })))
    expect(bc).not.toHaveBeenCalled()
    const activity = { bridgeWorking: true, bridgeStatus: "connected" }
    sessions.updateSession("background", { metadata: activity })
    sessions.setActiveSession("background")
    expect(sessions.getActiveSession()?.metadata).toEqual({ ...choices, ...activity })
  })

  it("boot reconcile: a dangling activeSessionId (its session gone) is cleared", () => {
    const bootDir = tmp()
    process.env.APPDATA = bootDir
    writeFileSync(join(bootDir, "sessions.json"), JSON.stringify({
      projects: [], sessions: [], activeSessionId: "ghost",
    }))
    sessions.initSessions(bootDir, bc)
    expect(sessions.listSessions().activeSessionId).toBeNull()
  })

  it("can acknowledge only the active id while broadcasting the full session list", () => {
    const a = sessions.newSession()
    sessions.newSession()
    bc.mockClear()
    expect(sessions.setActiveSession(a.id, "active-only")).toEqual({ activeSessionId: a.id })
    expect(bc).toHaveBeenCalledWith("kamin:sessions:changed", sessions.listSessions())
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
      expect(sessions.getActiveSession()).not.toHaveProperty("shellChoice")
    }
    off.dispose()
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
      .toEqual({ activeSessionId: a.id, activeRevision: activeRevision! + 1 })
  })

  it("setActiveSession reactivates an inactive session", () => {
    const s = sessions.newSession()
    sessions.deactivateSession(s.id)
    expect(sessions.listSessions().sessions[0]?.open).toBe(false)
    sessions.setActiveSession(s.id)
    expect(sessions.listSessions().sessions[0]?.open).toBe(true)
    expect(sessions.listSessions().activeSessionId).toBe(s.id)
  })

  it("moveSessionBefore reorders the stored array (null → end)", () => {
    const a = sessions.newSession(undefined, "A")
    sessions.newSession(undefined, "B")
    const c = sessions.newSession(undefined, "C")
    sessions.moveSessionBefore(c.id, a.id) // C before A
    expect(sessions.listSessions().sessions.map((s) => s.name)).toEqual(["C", "A", "B"])
    sessions.moveSessionBefore(c.id, null) // C to the end
    expect(sessions.listSessions().sessions.map((s) => s.name)).toEqual(["A", "B", "C"])
  })

  it("update shallow-merges metadata (Phase-3 control path)", () => {
    const s = sessions.newSession()
    sessions.updateSession(s.id, { metadata: { conv: "abc" } })
    sessions.updateSession(s.id, { metadata: { model: "opus" } })
    const got = sessions.listSessions().sessions.find((x) => x.id === s.id)
    expect(got?.metadata).toEqual({ conv: "abc", model: "opus" })
  })
})

it("closes only open unpinned sessions in one snapshot and reassesses pins at execution", () => {
  const first = sessions.newSession(undefined, "First")
  const pin = sessions.newSession(undefined, "Pinned")
  const sleeping = sessions.newSession(undefined, "Asleep")
  sessions.deactivateSession(sleeping.id)
  const active = sessions.newSession(undefined, "Last")
  sessions.updateSession(active.id, { metadata: { bridgeWorking: true } })
  sessions.setSessionPinned(pin.id, true)
  bc.mockClear()
  const snap = sessions.closeUnpinned()
  expect(snap.activeSessionId).toBe(pin.id)
  expect(snap.sessions.filter(s => s.open).map(s => s.id)).toEqual([pin.id])
  expect(snap.sessions).toHaveLength(4)
  const row = (id: string) => snap.sessions.find(s => s.id === id)
  expect(row(active.id)).toMatchObject({ open: false, metadata: { bridgeWorking: true } })
  expect(row(first.id)?.open).toBe(false)
  expect(row(sleeping.id)).toEqual({ ...sleeping, open: false })
  sessions.closeUnpinned()
  expect(bc).toHaveBeenCalledTimes(1)

})

it("leaves no selection without open pins and keeps an active pinned chat", () => {
  const row = sessions.newSession()
  sessions.newSession()
  sessions.setSessionPinned(row.id, true)
  sessions.setActiveSession(row.id)
  expect(sessions.closeUnpinned().activeSessionId).toBe(row.id)
  sessions.setSessionPinned(row.id, false)
  expect(sessions.closeUnpinned().activeSessionId).toBeNull()
})

it("remembers a creation across a lost reply and a new host without opening a second tab", async () => {
  const { JsonStore } = await import("../json-store.js")
  const create = sessions.strip(sessions.newNoFolderSession)
  const first = { strip: "one-window", order: 1 }
  const reply = create(first)
  const id = sessions.getActiveSession()!.id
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
