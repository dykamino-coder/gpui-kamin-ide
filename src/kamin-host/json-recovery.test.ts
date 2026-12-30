//! Boot the parent and the child-owned stores against the same isolated profile.
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import type * as Promises from "node:fs/promises"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { JsonStore } from "./json-store.js"
import { getAppPrefs, setAppPrefs } from "./services/app-prefs.js"
import { getAllConfig, initConfig, updateConfig } from "./services/config.js"
import { buildServiceMethods, disposeServices } from "./services/index.js"
import * as sessions from "./services/sessions.js"
import * as storage from "./services/storage.js"
import * as workspace from "./services/workspace.js"
import { setStoreReporter } from "./store-recovery.js"
import { testDirectories } from "./test-directories.js"

vi.mock("node:fs", { spy: true })
// Drive busy reads with the same virtual clock before and after boot.
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof Promises>()
  const sync = await import("node:fs")
  return { ...fs, readFile: async (path: string, encoding?: BufferEncoding) =>
    encoding ? await fs.readFile(path, encoding) : sync.readFileSync(path) }
})
const tmp = testDirectories()
const fs = await vi.importActual<{ readFileSync: typeof readFileSync }>("node:fs")
const broadcast = vi.fn<(channel: string, payload: unknown) => void>()
afterEach(async () => {
  await disposeServices()
  vi.mocked(readFileSync).mockReset()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  broadcast.mockClear()
})

const row = { id: "a", name: "A", projectId: "p", createdAt: 1, lastOpened: 1 }
const snapshot = {
  projects: [{ id: "p", folderPath: null, createdAt: 1 }],
  sessions: [row], activeSessionId: null, bridgeImported: true,
}
const root = tmp()
const folder = createHash("sha1").update(root).digest("hex").slice(0, 16)
const panel = { title: "A", viewType: "v", state: {} }
const samples: [string, object, object, () => unknown, () => unknown][] = [
  ["sessions", snapshot, { ...snapshot, sessions: [null, row] },
    () => sessions.listSessions().sessions[0]?.name, () => sessions.newNoFolderSession()],
  ["workspace", { path: null }, { path: false },
    () => workspace.getWorkspaceFolder().path, () => workspace.setWorkspaceFolder(null)],
  ["app-prefs", { backgroundToasts: false }, { backgroundToasts: false, skipDeleteConfirm: "yes" },
    () => getAppPrefs().backgroundToasts, () => setAppPrefs({ backgroundToasts: true })],
  ["config", { values: { key: "A" } }, { values: { key: "A", "": "bad" } },
    () => getAllConfig().key, () => updateConfig("key", "B", 1)],
  ["global-state", { byExt: { ext: { key: "A" } } }, { byExt: { ext: { key: "A" }, bad: null } },
    () => storage.globalGet("ext", "key"), () => { storage.globalUpdate("ext", "key", "B") }],
  ["secrets", { byExt: { ext: { key: "A" } } }, { byExt: { ext: { key: "A", bad: false } } },
    () => storage.secretGet("ext", "key"), () => { storage.secretSet("ext", "key", "B") }],
  ["workspace-state", { byFolder: { [folder]: { ext: { key: "A" } } } }, { byFolder: { bad: null, [folder]: { ext: { key: "A" } } } },
    () => storage.workspaceGet("ext", "key"), () => { storage.workspaceUpdate("ext", "key", "B") }],
  ["webview-panels", { byFolder: { "": [panel] } }, { byFolder: { "": [false, panel] } },
    () => storage.loadWebviewPanels(null)[0]?.title, () => { storage.saveWebviewPanels([], null) }],
]

function boot(dir: string) {
  vi.stubEnv("APPDATA", dir)
  const methods = buildServiceMethods({ dataDir: dir, legacyWorkspacePath: null, broadcast })
  initConfig(dir)
  storage.initStorage(dir)
  return methods
}

function profile(name: string, raw: string) {
  const dir = tmp()
  const path = join(dir, `${name}.json`)
  writeFileSync(path, raw)
  if (name !== "sessions") writeFileSync(join(dir, "sessions.json"), JSON.stringify(snapshot))
  return { dir, path }
}

for (const [name, good, partial, read, change] of samples) {
  for (const [kind, raw] of [["corrupt", "{invalid"], ["partial", JSON.stringify(partial)]] as const) {
    it(`boots with ${kind} ${name}, verifies original and keeps usable rows`, async () => {
      const { dir } = profile(name, raw)
      const methods = boot(dir)
      expect(methods.get("kamin:sessions:list")?.()).toBeDefined()
      if (name === "workspace-state") workspace.setWorkspaceFolderMirror(root)
      if (kind === "partial") {
        if (name === "app-prefs") expect(getAppPrefs()).toEqual({ backgroundToasts: false, skipDeleteConfirm: false })
        else if (name === "workspace") expect(read()).toBeNull()
        else expect(read()).toBe("A")
      }
      await change()
      expect(JsonStore.flushAllSync()).toBe(true)
      const backup = readdirSync(dir).find(file => file.startsWith(name) && file.endsWith(".corrupt"))
      expect(fs.readFileSync(join(dir, backup ?? ""), "utf8")).toBe(raw)
      const event = broadcast.mock.calls.find(([key, payload]) =>
        key === "kamin:notification:show" && JSON.stringify(payload).includes(backup ?? "missing"))
      expect(event).toBeDefined()
    })
  }

  for (const released of [false, true]) {
    it(`boots while ${name} is busy ${released ? "for two seconds" : "indefinitely"}`, async () => {
      vi.useFakeTimers()
      const raw = JSON.stringify(good)
      const { dir, path } = profile(name, raw)
      const start = Date.now()
      let reads = 0
      vi.mocked(readFileSync).mockImplementation((...args) => {
        if (args[0] === path) {
          reads++
          if (!released || Date.now() - start < 2000) throw Object.assign(new Error("busy"), { code: "EBUSY" })
        }
        return fs.readFileSync(...args)
      })
      const methods = boot(dir)
      if (name === "workspace-state") workspace.setWorkspaceFolderMirror(root)
      if (name === "sessions") {
        expect(() => methods.get("kamin:sessions:list")?.()).toThrow(/STORE_UNAVAILABLE/)
        expect(sessions.reimportBridgeSessions).toThrow(/STORE_UNAVAILABLE/)
        expect(broadcast).not.toHaveBeenCalledWith("kamin:sessions:changed", expect.anything())
      } else expect(methods.get("kamin:sessions:list")?.()).toMatchObject({ sessions: [row] })
      await expect(Promise.resolve().then(change)).rejects.toThrow(/STORE_UNAVAILABLE/)
      await vi.advanceTimersByTimeAsync(6000)
      expect(reads).toBeGreaterThan(3)
      expect(reads).toBeLessThan(15)
      JsonStore.flushAllSync()
      expect(fs.readFileSync(path, "utf8")).toBe(raw)
      if (!released) return
      if (name === "sessions") expect(broadcast).toHaveBeenCalledWith("kamin:sessions:changed", expect.objectContaining({ sessions: [row] }))
      if (name === "workspace") expect(read()).toBeNull()
      else if (name === "app-prefs") expect(read()).toBe(false)
      else expect(read()).toBe("A")
      await change()
    })
  }
}

it.each([["sessions", "Projects and sessions: restored"], ["config", "Settings: restored"]])("restores the previous good %s after a zero-filled write", (name, title) => {
  const dir = tmp()
  const store = new JsonStore(dir, name, { revision: 0 })
  for (const revision of [1, 2]) {
    store.set({ revision })
    expect(JsonStore.flushAllSync()).toBe(true)
  }
  writeFileSync(join(dir, `${name}.json`), Buffer.alloc(100))
  setStoreReporter(broadcast)
  expect(new JsonStore(dir, name, { revision: 0 }).get().revision).toBe(1)
  // The toast shows its first lines: they tell what happened, not where the file is.
  const shown = broadcast.mock.calls[0]?.[1] as { message: string }
  expect(shown).toMatchObject({ title, sticky: true })
  expect(shown.message.split("\n")[0]).toMatch(/^The file was damaged\. The previous save is in use/)
})

it.each(["write", "verification"])("uses memory only after failed backup %s", failure => {
  const { dir, path } = profile("app-prefs", "{invalid")
  if (failure === "write") {
    vi.mocked(writeFileSync).mockImplementationOnce(() => { throw new Error("full") })
  } else {
    vi.mocked(readFileSync).mockImplementation((...args) =>
      String(args[0]).endsWith(".corrupt") ? Buffer.from("different") : fs.readFileSync(...args))
  }
  boot(dir)
  setAppPrefs({ skipDeleteConfirm: true })
  expect(getAppPrefs().skipDeleteConfirm).toBe(true)
  JsonStore.flushAllSync()
  expect(fs.readFileSync(path, "utf8")).toBe("{invalid")
  expect(JSON.stringify(broadcast.mock.calls)).toContain("Changes are not saved now")
})
