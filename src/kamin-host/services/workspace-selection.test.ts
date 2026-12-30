import { mkdirSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { shareEditorOptions } from "../exthost-bridge/editor-options.js"
import { deferred, testDirectories } from "../test-directories.js"
import { getAllConfig, initConfig, initialSettings, updateConfig } from "./config.js"
import { initStorage, prepareStorage, storageDir } from "./storage.js"
import { getWorkspaceFolder, onWorkspaceChange, onWorkspaceSelection, setWorkspaceFolderMirror } from "./workspace.js"

vi.mock("node:fs/promises", { spy: true })
const tmp = testDirectories()
const setting = "editor.tabSize"
const layer = '{"editor.tabSize":2}'

function project() {
  const dir = tmp()
  mkdirSync(join(dir, ".vscode"))
  writeFileSync(join(dir, ".vscode", "settings.json"), layer)
  return dir
}

it("publishes the right override and a writable directory on the first folder callback", async () => {
  const data = tmp()
  const a = project()
  const b = project()
  const gate = deferred<string>()
  setWorkspaceFolderMirror(a)
  initConfig(data)
  initStorage(data)
  await initialSettings()
  await prepareStorage("demo")
  const sizes: unknown[] = []
  const stop = shareEditorOptions((_, payload) => { sizes.push((payload as { tabSize: unknown }).tabSize) })
  const late: unknown[] = []
  let unsubscribe = () => { /* not registered yet */ }
  const seen: unknown[] = []
  const off = onWorkspaceChange(path => {
    seen.push([path, getAllConfig()[setting]])
    const dir = storageDir("demo")
    if (!dir) throw new Error("missing folder")
    writeFileSync(join(dir, "first"), "ok")
  })
  try {
    vi.mocked(readFile).mockImplementationOnce(() => gate.promise)
    setWorkspaceFolderMirror(b)
    unsubscribe = shareEditorOptions((_, payload) => { late.push((payload as { tabSize: unknown }).tabSize) })
    expect(getWorkspaceFolder().path).toBe(b)
    await updateConfig(setting, 8, 1)
    expect(seen).toEqual([])
    expect(sizes).toEqual([2])
    gate.resolve(layer)
    await initialSettings()
    expect(seen).toEqual([[b, 2]])
    expect(sizes).toEqual([2, 2])
    expect(late).toEqual([2])
    expect(await readFile(join(storageDir("demo") ?? "", "first"), "utf8")).toBe("ok")
  } finally {
    gate.resolve(layer)
    unsubscribe()
    stop()
    off()
    setWorkspaceFolderMirror(null)
  }
})

it("moves view ownership immediately but never announces an obsolete visit", async () => {
  const a = project()
  const b = project()
  const delayed = deferred<string>()
  const selected: unknown[] = []
  const announced: unknown[] = []
  initConfig(tmp())
  const stop = onWorkspaceSelection(path => { selected.push(path) })
  const off = onWorkspaceChange(path => { announced.push(path) })
  try {
    vi.mocked(readFile).mockImplementationOnce(() => delayed.promise)
    setWorkspaceFolderMirror(a)
    setWorkspaceFolderMirror(b)
    setWorkspaceFolderMirror(a)
    expect(selected).toEqual([a, b, a])
    expect(announced).toEqual([])
    await initialSettings()
    delayed.resolve('{"editor.tabSize":9}')
    await Promise.resolve()
    expect(announced).toEqual([a])
    expect(getAllConfig()[setting]).toBe(2)
  } finally {
    delayed.resolve(layer)
    off()
    stop()
    setWorkspaceFolderMirror(null)
  }
})
