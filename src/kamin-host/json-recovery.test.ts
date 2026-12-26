//! Exercise the real boot paths with synthetic state and injected read failures.
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { JsonStore } from "./json-store.js"
import { initAppPrefs } from "./services/app-prefs.js"
import { initConfig } from "./services/config.js"
import { initSessions, listSessions, reimportBridgeSessions } from "./services/sessions.js"
import { initStorage } from "./services/storage.js"
import { initWorkspace } from "./services/workspace.js"
import { testDirectories } from "./test-directories.js"

vi.mock("node:fs", { spy: true })
const tmp = testDirectories()
const fs = await vi.importActual<{ readFileSync: typeof readFileSync }>("node:fs")
afterEach(() => {
  vi.mocked(readFileSync).mockReset()
  vi.unstubAllEnvs()
  JsonStore.flushAllSync()
})

const ids = ["one", "two"]
const sessions = {
  projects: ids.map(id => ({ id, folderPath: null })),
  sessions: ids.map(id => ({ id, name: id, projectId: id, layout: { width: 123 } })),
  activeSessionId: null, bridgeImported: true,
}
const stores: [string, (dir: string) => void, object, object][] = [
  ["sessions", dir => { initSessions(dir, vi.fn()) }, sessions, { sessions: [] }],
  ["workspace", dir => initWorkspace(dir, null, dir), { path: null }, { path: false }],
  ["app-prefs", initAppPrefs, { backgroundToasts: true }, { skipDeleteConfirm: "false" }],
  ["config", initConfig, { values: {} }, { values: [] }],
  ["global-state", initStorage, { byExt: {} }, { byExt: { sample: null } }],
  ["secrets", initStorage, { byExt: {} }, { byExt: [] }],
  ["workspace-state", initStorage, { byFolder: {} }, { byFolder: { a: false } }],
  ["webview-panels", initStorage, { byFolder: {} }, { byFolder: { a: {} } }],
]

it.each(stores)("retries a busy %s before serving or saving", (name, boot, fixture) => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  const path = join(dir, `${name}.json`)
  writeFileSync(path, JSON.stringify(fixture))
  let reads = 0
  vi.mocked(readFileSync).mockImplementation((...args) => {
    if (args[0] === path && ++reads === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" })
    return fs.readFileSync(...args)
  })
  boot(dir)
  JsonStore.flushAllSync()
  if (name === "sessions") {
    boot(dir)
    expect(listSessions().sessions).toEqual(sessions.sessions)
  }
  expect(reads).toBeGreaterThanOrEqual(2)
})

it.each(stores)("blocks unavailable %s without migration or backup", (name, boot, fixture) => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  const path = join(dir, `${name}.json`)
  writeFileSync(path, JSON.stringify(fixture))
  vi.mocked(readFileSync).mockImplementation((...args) => {
    if (args[0] === path) throw Object.assign(new Error("busy"), { code: "EBUSY" })
    return fs.readFileSync(...args)
  })
  expect(() => { boot(dir) }).toThrow()
  if (name === "sessions") {
    expect(listSessions).toThrow()
    expect(reimportBridgeSessions).toThrow()
  }
  JsonStore.flushAllSync()
  expect(fs.readFileSync(path, "utf8")).toBe(JSON.stringify(fixture))
  expect(readdirSync(dir)).toEqual([`${name}.json`])
  expect(vi.mocked(readFileSync).mock.calls.some(([p]) => String(p).includes("bridge-config"))).toBe(false)
})

it.each(stores)("preserves corrupt %s verbatim and blocks startup", (name, boot, _, malformed) => {
  for (const raw of ["{", "null", JSON.stringify(malformed)]) {
    const dir = tmp()
    vi.stubEnv("APPDATA", dir)
    const path = join(dir, `${name}.json`)
    writeFileSync(path, raw)
    expect(() => { boot(dir) }).toThrow(/invalid/i)
    JsonStore.flushAllSync()
    expect(fs.readFileSync(path, "utf8")).toBe(raw)
    const backup = readdirSync(dir).filter(file => file.includes(".corrupt"))
    expect(backup).toHaveLength(1)
    expect(fs.readFileSync(join(dir, backup[0] ?? ""), "utf8")).toBe(raw)
  }
})
