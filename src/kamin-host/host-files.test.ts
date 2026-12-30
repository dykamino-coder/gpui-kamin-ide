import type * as Promises from "node:fs/promises"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { mirrorSessions } from "./exthost-bridge/child.js"
import { buildServiceMethods, disposeServices } from "./services/index.js"
import { loadSessions } from "./services/seed-sessions.js"
import { deleteSession, initSessions, listSessions, newSessionInFolder, reimportBridgeSessions, setActiveSession } from "./services/sessions.js"
import { getWorkspaceFolder } from "./services/workspace.js"
import { deferred, testDirectories } from "./test-directories.js"

vi.mock("node:fs/promises", { spy: true })
const tmp = testDirectories()

it("a late missing-folder reply cannot clear the next selection, including during close", async () => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  const a = tmp()
  const b = tmp()
  const blocked = deferred<never>()
  const broadcast = vi.fn()
  const child = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  const rpc = buildServiceMethods({ dataDir: dir, legacyWorkspacePath: null, broadcast, flushChild: child })
  try {
    const first = newSessionInFolder(a)
    const second = newSessionInFolder(b)
    const base = listSessions()
    vi.mocked(stat).mockImplementationOnce(() => blocked.promise)
    const select = rpc.get("kamin:sessions:setActive")
    expect(select?.(first.id, "active-only", null, "selection-v1")).toEqual({ activeSessionId: first.id })
    expect(getWorkspaceFolder().path).toBe(a)
    const delta = broadcast.mock.calls.find(call => call[2])?.[2] as { selected: string; lastOpened: number }
    expect(delta.selected).toBe(first.id)
    expect(delta.lastOpened).toBeTypeOf("number")
    expect(mirrorSessions(base, delta)).toEqual(listSessions())
    expect(base.activeSessionId).toBe(second.id)
    setActiveSession(second.id)
    blocked.reject(Object.assign(new Error("gone"), { code: "ENOENT" }))
    await Promise.resolve()
    expect(getWorkspaceFolder().path).toBe(b)
    expect(await rpc.get("kamin:sessions:flush")?.()).toBe(false)
    expect(await rpc.get("kamin:sessions:flush")?.()).toBe(true)
  } finally {
    vi.unstubAllEnvs()
    await disposeServices()
  }
})

it("refuses legacy removal on a damaged source and confirms only after publishing the import", async () => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  try {
    initSessions(dir, vi.fn())
    await disposeServices()
    const legacy = join(dir, "Electron")
    await mkdir(legacy)
    const file = join(legacy, "open-claude-bridge-config.json")
    await writeFile(file, "{")
    await expect(reimportBridgeSessions()).rejects.toThrow(/original files/)
    await writeFile(file, JSON.stringify({ savedSessionsByToken: { demo: [{ conversationId: "demo" }] } }))
    vi.mocked(writeFile).mockRejectedValueOnce(new Error("disk full"))
    await expect(reimportBridgeSessions()).rejects.toThrow(/Saving imported sessions failed/)
    expect(await reimportBridgeSessions()).toBe(0)
    expect(await readFile(join(dir, "sessions.json"), "utf8")).toContain('"conversationId":"demo"')
    expect(listSessions().sessions).toHaveLength(1)
  } finally {
    vi.unstubAllEnvs()
    await disposeServices()
  }
})

it("checks both historical formats on disk and refuses deletion if the source changed", async () => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  try {
    initSessions(dir, vi.fn())
    await disposeServices()
    const legacy = join(dir, "Electron")
    await mkdir(legacy)
    const file = join(legacy, "open-claude-bridge-config.json")
    await writeFile(file, JSON.stringify({
      savedSessionsByToken: { demo: [{ conversationId: "label", label: 7 }] },
      savedSessions: [{ conversationId: "flat" }],
    }))
    expect(await reimportBridgeSessions()).toBe(2)
    expect(loadSessions(dir).get().sessions.map(row => row.name)).toEqual(["7", "Session"])
    await writeFile(file, JSON.stringify({ savedSessions: [{ conversationId: "invalid", cwd: {} }] }))
    await expect(reimportBridgeSessions()).rejects.toThrow(/original files/)
    expect(listSessions().sessions).toHaveLength(2)
    await writeFile(file, "{}")
    const fs = await vi.importActual<typeof Promises>("node:fs/promises")
    vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
      await fs.writeFile(file, JSON.stringify({ savedSessions: [{ conversationId: "late" }] }))
      await fs.writeFile(...args)
    })
    await expect(reimportBridgeSessions()).rejects.toThrow(/original files/)
  } finally {
    vi.unstubAllEnvs()
    await disposeServices()
  }
})

it("a delete after a rescan begins wins over its delayed legacy read", async () => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  try {
    const legacy = join(dir, "Electron")
    await mkdir(legacy)
    await writeFile(join(legacy, "open-claude-bridge-config.json"), JSON.stringify({
      savedSessionsByToken: { demo: [{ conversationId: "chat", label: "legacy" }] },
    }))
    initSessions(dir, vi.fn())
    await disposeServices()
    const id = listSessions().sessions[0]?.id
    if (!id) throw new Error("missing seed")
    const rescan = reimportBridgeSessions()
    expect(deleteSession(id).sessions).toEqual([])
    expect(await rescan).toBe(0)
    expect(loadSessions(dir).get().sessions).toEqual([])
  } finally {
    vi.unstubAllEnvs()
    await disposeServices()
  }
})
