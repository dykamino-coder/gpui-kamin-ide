import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { URI } from "vscode-uri"
import type { HostFs } from "../host-services.js"
import { WorkspaceEdit } from "./classes-core.js"
import { toWorkspaceEditDto } from "./language-feature-dtos-nav.js"
import type { NsHooks } from "./ns-builders.js"
import type { DocumentsApi } from "./ns-documents.js"
import { buildWorkspace } from "./ns-workspace.js"
import { applyResources } from "./workspace-resources.js"

const local = URI.file(join(process.cwd(), "fake.txt"))
const other = local.with({ scheme: "memfs" })
function fixture(answer?: string) {
  const io = vi.fn(() => Promise.resolve({ type: "file" }))
  const fs = Object.fromEntries(["stat", "readFile", "writeFile", "readDirectory", "createDirectory",
    "delete", "copy", "rename", "createExclusive"].map(name => [name, io]))
  const idle = () => undefined
  const showMessage = vi.fn(() => Promise.resolve(answer))
  const hooks = { showMessage, workspaceHost: { fs, getFolderPath: idle, onDidChangeFolder: idle,
    config: { onDidChange: idle } } } as unknown as NsHooks
  return { ...buildWorkspace(hooks, { list: () => [] } as unknown as DocumentsApi, "test.writer"), showMessage, io }
}
it("rejects every unserved URI before local I/O", async () => {
  const { fs, io } = fixture()
  for (const call of [
    () => fs.stat(other), () => fs.readDirectory(other), () => fs.readFile(other),
    () => fs.writeFile(other, new Uint8Array()), () => fs.createDirectory(other),
    () => fs.delete(other), () => fs.rename(local, other), () => fs.rename(other, local),
    () => fs.copy(local, other), () => fs.copy(other, local),
  ]) await expect(call()).rejects.toThrow()
  expect(io).not.toHaveBeenCalled()
})
it.each(["create", "rename", "delete"])("cancellation blocks entire batch for %s", async kind => {
  const { applyEdit, showMessage, io } = fixture()
  const edit = new WorkspaceEdit()
  const meta = { needsConfirmation: true, label: "unsafe" }
  if (kind === "create") edit.createFile(local, { overwrite: true }, meta)
  if (kind === "rename") edit.renameFile(local, URI.file(`${local.fsPath}.bak`), { overwrite: true }, meta)
  if (kind === "delete") edit.deleteFile(local, {}, meta)
  expect(await applyEdit(edit)).toBe(false)
  expect(io).not.toHaveBeenCalled()
  expect(showMessage).toHaveBeenCalledOnce()
})
it("asks once with the extension and all targets, including names with spaces", async () => {
  const { applyEdit, showMessage, io } = fixture()
  const second = URI.file(`${local.fsPath} second.txt`)
  const edit = new WorkspaceEdit()
  edit.deleteFile(local, {}, { needsConfirmation: true, label: "ask" })
  edit.deleteFile(second)
  expect(await applyEdit(edit)).toBe(false)
  expect(showMessage).toHaveBeenCalledWith("warning", expect.any(String), ["Cancel", "Apply"], {
    workspaceEdit: { extension: "test.writer", files: [
      { path: local.fsPath, action: "Delete" }, { path: second.fsPath, action: "Delete" },
    ] },
  })
  expect(io).not.toHaveBeenCalled()
})
it("a confirmed delete requires the recycle bin", async () => {
  const { applyEdit, io, showMessage } = fixture("Apply")
  const edit = new WorkspaceEdit()
  edit.deleteFile(local, { recursive: true }, { needsConfirmation: true, label: "remove" })
  expect(await applyEdit(edit)).toBe(true)
  expect(showMessage).toHaveBeenCalledOnce()
  expect(io).toHaveBeenLastCalledWith(expect.any(String), true, true)
})

it("rejects a remote target before applying an earlier local edit", async () => {
  const { applyEdit, io } = fixture("Apply")
  const edit = new WorkspaceEdit()
  edit.createFile(local)
  edit.renameFile(local, other)
  expect(await applyEdit(edit)).toBe(false)
  expect(io).not.toHaveBeenCalled()
})

it("a provider DTO cannot strip confirmation or unsupported schemes", () => {
  const pos = { line: 0, character: 0 }
  const range = { start: pos, end: pos }
  const meta = { needsConfirmation: true }
  const edit = new WorkspaceEdit()
  edit.set(local, [[{ range, newText: "test" }, meta]])
  expect(toWorkspaceEditDto(edit)).toBeNull()
  edit.replace(local, range, "ok", meta)
  expect(toWorkspaceEditDto(edit)).toBeNull()
  const remote = new WorkspaceEdit()
  remote.insert(other, pos, "invalid")
  expect(toWorkspaceEditDto(remote)).toBeNull()
})

it.each(["missing", "same", "different"])("overwrite checks %s bytes before asking", async status => {
  const approve = vi.fn(() => Promise.resolve(false))
  const write = vi.fn()
  const fs = {
    stat: () => {
      if (status === "missing") throw Object.assign(new Error(), { code: "ENOENT" })
      return Promise.resolve({ type: "file" })
    },
    readFile: () => Promise.resolve(Uint8Array.of(status === "same" ? 42 : 8)),
    createExclusive: write, writeFile: write,
  } as unknown as HostFs
  const e = new WorkspaceEdit()
  e.createFile(local, { overwrite: true, contents: Uint8Array.of(42) })
  expect(await applyResources(fs, e.fileOps, approve)).toBe(status !== "different")
  expect(approve).toHaveBeenCalledTimes(status === "different" ? 1 : 0)
  expect(write).toHaveBeenCalledTimes(status === "missing" ? 1 : 0)
})
it("one recycler for the entire edit and no success after a partial result", async () => {
  const close = vi.fn()
  const put = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("busy"))
  const recycler = vi.fn(() => ({ put, close }))
  const fs = { stat: () => Promise.resolve({ type: "file" }), recycler } as unknown as HostFs
  const e = new WorkspaceEdit()
  e.deleteFile(local)
  e.deleteFile(URI.file(`${local.fsPath}.bak`))
  expect(await applyResources(fs, e.fileOps, () => Promise.resolve(true))).toBe(false)
  expect(recycler).toHaveBeenCalledOnce()
  expect(put).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledOnce()
})
