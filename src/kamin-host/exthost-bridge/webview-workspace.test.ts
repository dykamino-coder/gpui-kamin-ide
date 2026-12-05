// A live child must not move pending restoration or late callbacks between roots.
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { Webviews } from "../../exthost/api/webview.js"
import { initStorage, loadWebviewPanels, saveWebviewPanels } from "../services/storage.js"
import { getWorkspaceFolder, onWorkspaceChange, setWorkspaceFolderMirror } from "../services/workspace.js"

it.each([false, true])("keeps project-owned pending and running restorations isolated (running=%s)", async (running) => {
  initStorage(mkdtempSync(join(tmpdir(), "kamin-panel-roots-")))
  const entry = (viewType: string) => ({ extensionId: "", viewType, title: viewType, state: { draft: viewType } })
  setWorkspaceFolderMirror("B")
  saveWebviewPanels([entry("B")])
  setWorkspaceFolderMirror("A")
  saveWebviewPanels([entry("A")])
  const broadcast = vi.fn()
  const host = new Webviews(broadcast, {
    getFolderPath: () => getWorkspaceFolder().path,
    onDidChangeFolder: onWorkspaceChange,
  }, { load: loadWebviewPanels, save: saveWebviewPanels })
  let finish: (() => void) | undefined
  let obsolete: { html: string } | undefined
  if (running) host.registerSerializer("A", { deserializeWebviewPanel: panel => {
    obsolete = (panel as { webview: { html: string } }).webview
    return new Promise<void>(resolve => { finish = resolve })
  } })
  host.restore()
  setWorkspaceFolderMirror("B")
  host.createPanel("new-B", "new-B", 1, {})
  const deserialize = vi.fn<(panel: unknown, state: unknown) => void>()
  host.registerSerializer("A", { deserializeWebviewPanel: deserialize })
  host.registerSerializer("B", { deserializeWebviewPanel: deserialize })
  expect(deserialize.mock.calls.map(([, state]) => state)).toEqual([{ draft: "B" }])
  const before = broadcast.mock.calls.length
  if (obsolete) obsolete.html = "late-A"
  finish?.()
  await new Promise(resolve => setImmediate(resolve))
  expect(broadcast).toHaveBeenCalledTimes(before)
  expect(loadWebviewPanels().map(e => e.viewType).sort()).toEqual(["B", "new-B"])
  setWorkspaceFolderMirror("A")
  expect(loadWebviewPanels()).toEqual([entry("A")])
  host.dispose()
})
