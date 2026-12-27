//! Exercise the actual extension context, document mirror and request relay.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { URI } from "vscode-uri"
import { buildStorageHost, buildWorkspaceHost, type ChildDeps } from "../kamin-host/exthost-bridge/child-proxies.js"
import * as mirror from "../kamin-host/services/documents.js"
import { initStorage } from "../kamin-host/services/storage.js"
import { setWorkspaceFolderMirror } from "../kamin-host/services/workspace.js"
import { testDirectories } from "../kamin-host/test-directories.js"
import { Range, WorkspaceEdit } from "./api/classes-core.js"
import type { NsHooks } from "./api/ns-builders.js"
import { buildDocuments } from "./api/ns-documents.js"
import { buildWorkspace } from "./api/ns-workspace.js"
import { makeContext } from "./loader-context.js"

const tmp = testDirectories()
const request = vi.fn().mockResolvedValue(false)
const call = vi.fn().mockResolvedValue(undefined)
function api() {
  const workspaceHost = buildWorkspaceHost({ call, requestRenderer: request } as unknown as ChildDeps)
  const hooks = { workspaceHost } as NsHooks
  return buildWorkspace(hooks, buildDocuments(hooks))
}
afterEach(() => {
  for (const doc of mirror.listDocs()) {
    mirror.syncDocClose(doc.uri, "first")
    mirror.syncDocClose(doc.uri, "second")
    mirror.syncDocClose(doc.uri)
  }
  setWorkspaceFolderMirror(null)
  request.mockReset().mockResolvedValue(false)
  call.mockReset().mockResolvedValue(undefined)
})

it("keeps a retained context aligned with workspace state through A, B and no folder", async () => {
  const a = tmp()
  const b = tmp()
  initStorage(tmp())
  setWorkspaceFolderMirror(a)
  const context = makeContext(tmp(), [], {} as never, buildStorageHost(() => Promise.reject(new Error("unused"))), "example.test")
  const path = () => {
    const dir = context.storagePath
    if (!dir) throw new Error("missing directory")
    expect(context.storageUri?.fsPath).toBe(dir)
    return join(dir, "state")
  }
  const first = path()
  writeFileSync(first, "A")
  await context.workspaceState.update("id", "A")
  setWorkspaceFolderMirror(b)
  writeFileSync(path(), "B")
  await context.workspaceState.update("id", "B")
  expect(readFileSync(first, "utf8")).toBe("A")
  expect(context.workspaceState.get("id")).toBe("B")
  setWorkspaceFolderMirror(null)
  expect(context.storageUri).toBeUndefined()
  expect(context.storagePath).toBeUndefined()
  setWorkspaceFolderMirror(a)
  expect(path()).toBe(first)
  expect(context.workspaceState.get("id")).toBe("A")
})

it("rejects stale workspace storage paths before forwarding writes", async () => {
  initStorage(tmp())
  setWorkspaceFolderMirror(tmp())
  const ctx = makeContext(tmp(), [], {} as never, buildStorageHost(() => Promise.reject(new Error("unused"))), "example.test")
  const cached = URI.file(join(ctx.storagePath ?? "", "state"))
  setWorkspaceFolderMirror(tmp())
  await expect(api().fs.writeFile(cached, Uint8Array.of(1))).rejects.toThrow(/workspace/i)
  const current = URI.file(join(ctx.storagePath ?? "", "new"))
  const fs = api().fs
  await expect(fs.rename(cached, current)).rejects.toThrow(/workspace/i)
  await expect(fs.copy(current, cached)).rejects.toThrow(/workspace/i)
  await expect(fs.delete(cached)).rejects.toThrow(/workspace/i)
  await expect(fs.createDirectory(cached)).rejects.toThrow(/workspace/i)
  expect(call).not.toHaveBeenCalled()
  await fs.writeFile(current, Uint8Array.of(1))
  expect(call).toHaveBeenCalledOnce()
})

function open(complete?: boolean) {
  const doc = { uri: join(tmp(), "note"), content: "visible", languageId: "txt", version: 4, dirty: true, complete }
  mirror.syncDocOpen(doc, "first")
  return doc
}

it.each([false, undefined])("never saves incomplete or legacy mirrors (%s)", async complete => {
  open(complete)
  const doc = api().textDocuments[0]
  expect(await doc?.save()).toBe(false)
  expect(request).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
})

it("passes identity and revision without bytes and rejects stale document handles", async () => {
  const doc = open(true)
  const ws = api()
  const td = ws.textDocuments[0]
  expect(td?.isDirty).toBe(true)
  request.mockResolvedValueOnce(true)
  expect(await td?.save()).toBe(true)
  expect(request).toHaveBeenCalledWith("kamin:editor:save", { uri: doc.uri, owner: "first", version: 4, complete: true })
  expect(call).not.toHaveBeenCalled()
  mirror.syncDocClose(doc.uri, "first")
  mirror.syncDocOpen(doc, "second")
  expect(await td?.save()).toBe(false)
  expect(request).toHaveBeenCalledOnce()
})

it("waits for Save All even without mirrored tabs and refuses missing support", async () => {
  const ws = api()
  let resolve!: (saved: boolean) => void
  request.mockReturnValueOnce(new Promise<boolean>(done => { resolve = done }))
  const result = ws.saveAll()
  expect(request).toHaveBeenCalledWith("kamin:editor:saveAll", { includeUntitled: false })
  resolve(false)
  expect(await result).toBe(false)
  request.mockRejectedValueOnce(new Error("unknown method"))
  expect(await ws.saveAll()).toBe(false)
})

it("declines mixed text and file edits before any disk request", async () => {
  const doc = open(true)
  const ws = api()
  const edit = new WorkspaceEdit()
  edit.deleteFile(URI.file(join(tmp(), "keep")))
  edit.replace(URI.file(doc.uri), new Range(0, 0, 0, 1), "x")
  expect(await ws.applyEdit(edit)).toBe(false)
  expect(call).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

it("ignores stale save events and accepts only the matching revision", () => {
  const doc = open(true)
  const ws = api()
  const saved = vi.fn()
  ws.onDidSaveTextDocument(saved)
  mirror.syncDocSave(doc.uri, "second", 4)
  mirror.syncDocSave(doc.uri, "first", 3)
  mirror.syncDocSave(doc.uri)
  expect(saved).not.toHaveBeenCalled()
  mirror.syncDocSave(doc.uri, "first", 4)
  expect(saved).toHaveBeenCalledOnce()
  expect(ws.textDocuments[0]?.isDirty).toBe(false)
})

it("keeps the URI handle while save authority follows the current owner", async () => {
  const doc = open(true)
  const ws = api()
  const first = ws.textDocuments[0]
  mirror.syncDocOpen(doc, "second")
  request.mockResolvedValue(true)
  expect(ws.textDocuments[0]).toBe(first)
  expect(await first?.save()).toBe(true)
  expect(request).toHaveBeenCalledWith("kamin:editor:save", { uri: doc.uri, owner: "second", version: 4, complete: true })
  request.mockClear()
  mirror.syncDocClose(doc.uri, "second")
  expect(await ws.textDocuments[0]?.save()).toBe(false)
  expect(request).not.toHaveBeenCalled()
  mirror.syncDocOpen(doc, "first")
  expect(ws.textDocuments[0]).toBe(first)
  expect(await first?.save()).toBe(true)
})

it("rejects multiple documents and previews before dispatching text edits", async () => {
  const doc = open(false)
  const ws = api()
  const edit = new WorkspaceEdit()
  edit.replace(URI.file(doc.uri), new Range(0, 0, 0, 1), "x")
  expect(await ws.applyEdit(edit)).toBe(false)
  mirror.syncDocOpen({ ...doc, complete: true }, "first")
  edit.replace(URI.file(join(tmp(), "two")), new Range(0, 0, 0, 1), "y")
  expect(await ws.applyEdit(edit)).toBe(false)
  expect(request).not.toHaveBeenCalled()
})

it("keeps a preview suffix on disk and declines malformed or unversioned saves", async () => {
  const doc = open(false)
  const bytes = `${"x".repeat(2_000_000)}KEEP`
  writeFileSync(doc.uri, bytes)
  const ws = api()
  request.mockResolvedValue(true)
  mirror.syncDocOpen({ ...doc, content: `${bytes.slice(0, -4)}\n\n… (truncated)` }, "first")
  expect(await ws.textDocuments[0]?.save()).toBe(false)
  mirror.syncDocOpen({ ...doc, complete: true, version: -1 }, "first")
  expect(await ws.textDocuments[0]?.save()).toBe(false)
  mirror.syncDocOpen({ ...doc, complete: true }, "first")
  mirror.syncDocChange(doc.uri, [], 5)
  expect(await ws.textDocuments[0]?.save()).toBe(false)
  expect(readFileSync(doc.uri, "utf8")).toBe(bytes)
  expect(request).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
})

it("forwards a clean revision and waits for explicit confirmation without faking a save event", async () => {
  const doc = open(true)
  mirror.syncDocOpen({ ...doc, dirty: false }, "first")
  const ws = api()
  const saved = vi.fn()
  ws.onDidSaveTextDocument(saved)
  request.mockResolvedValueOnce("true").mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  expect(await ws.textDocuments[0]?.save()).toBe(false)
  expect(await ws.textDocuments[0]?.save()).toBe(false)
  expect(await ws.saveAll(true)).toBe(true)
  expect(request).toHaveBeenLastCalledWith("kamin:editor:saveAll", { includeUntitled: true })
  expect(saved).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
})

it("preserves the editor's original path through a file URI round trip", async () => {
  const doc = open(true)
  const ws = api()
  const uri = URI.file(doc.uri)
  expect(await ws.openTextDocument(uri)).toBe(ws.textDocuments[0])
  const edit = new WorkspaceEdit()
  edit.replace(uri, new Range(0, 0, 0, 1), "x")
  request.mockResolvedValueOnce(true)
  expect(await ws.applyEdit(edit)).toBe(true)
  expect(request).toHaveBeenCalledWith("kamin:editor:applyVersionedEdits", {
    uri: doc.uri, owner: "first", complete: true, version: 4,
    edits: [{ range: { startLine: 0, startChar: 0, endLine: 0, endChar: 1 }, text: "x" }],
  })
  expect(call).not.toHaveBeenCalled()
})
