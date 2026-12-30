import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { getAllConfig, initConfig, openSettings, updateConfig } from "./config.js"
import { getWorkspaceFolder, setWorkspaceFolderMirror } from "./workspace.js"
import { beforeReady, buildServiceMethods, disposeServices } from "./index.js"

const tmp = testDirectories()
const file = (folder: string) => join(folder, ".vscode", "settings.json")
const tab = "editor.tabSize"

function profile() {
  const dataDir = tmp(), a = join(dataDir, "Alpha"), b = join(dataDir, "Beta")
  for (const folder of [a, b]) {
    mkdirSync(join(folder, ".vscode"), { recursive: true })
    writeFileSync(file(folder), JSON.stringify({ [tab]: folder === a ? 8 : 2, "reader.list": ["one"] }))
  }
  const projects = [a, b].map((folderPath, i) => ({ folderPath, id: String(i), createdAt: 1 }))
  const sessions = projects.map(({ id }) => ({ id, projectId: id, name: id, open: true, lastOpened: 1, createdAt: 1 }))
  const snapshot = { projects, sessions, activeSessionId: "0", bridgeImported: true }
  writeFileSync(join(dataDir, "sessions.json"), JSON.stringify(snapshot))
  return { dataDir, a, b, snapshot }
}

it("refuses stale arrays, refreshes the layer and retains the other editor's changes", async () => {
  const { dataDir, a, b, snapshot } = profile()
  setWorkspaceFolderMirror(a)
  initConfig(dataDir)
  openSettings.follow(snapshot)
  try {
    await vi.waitFor(() => { expect(openSettings.get(b)).toBeDefined() })
    const latest = { [tab]: 6, "reader.list": ["one", "two"] }
    writeFileSync(file(b), JSON.stringify(latest))
    setWorkspaceFolderMirror(b)
    const list = getAllConfig()["reader.list"] as string[]
    await expect(updateConfig("reader.list", [...list, "three"], 2)).rejects.toThrow("changed on disk")
    expect(JSON.parse(readFileSync(file(b), "utf8"))).toEqual(latest)
    expect(getAllConfig()).toMatchObject(latest)
  } finally {
    setWorkspaceFolderMirror(null)
    openSettings.follow(null)
  }
})

it.runIf(process.platform === "win32")("returns through the other spelling with the saved tab size", async () => {
  const { dataDir, a, b, snapshot } = profile()
  setWorkspaceFolderMirror(a)
  initConfig(dataDir)
  openSettings.follow(snapshot)
  try {
    await vi.waitFor(() => { expect(openSettings.get(b)).toBeDefined() })
    setWorkspaceFolderMirror(b.toUpperCase())
    await updateConfig(tab, 6, 2)
    setWorkspaceFolderMirror(a)
    expect(getAllConfig()[tab]).toBe(8)
    setWorkspaceFolderMirror(b)
    expect(getAllConfig()[tab]).toBe(6)
  } finally {
    setWorkspaceFolderMirror(null)
    openSettings.follow(null)
  }
})

it("withdraws a moved project and never recreates it on an immediate settings save", async () => {
  const { dataDir, b } = profile()
  const moved = join(dataDir, "Moved")
  const announced: unknown[] = []
  const methods = buildServiceMethods({ dataDir, legacyWorkspacePath: null, broadcast: (channel, payload) => {
    if (channel === "kamin:workspace:changed") announced.push(payload)
  } })
  try {
    await beforeReady()
    renameSync(b, moved)
    methods.get("kamin:sessions:setActive")?.("1")
    initConfig(dataDir)
    await expect(updateConfig(tab, 6, 2)).rejects.toThrow()
    await vi.waitFor(() => { expect(getWorkspaceFolder().path).toBeNull() })
    expect(announced.at(-1)).toBeNull()
    expect(existsSync(b)).toBe(false)
    expect(JSON.parse(readFileSync(file(moved), "utf8"))).toMatchObject({ [tab]: 2 })
  } finally { await disposeServices() }
})
