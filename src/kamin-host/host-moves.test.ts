import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { URI } from "vscode-uri"
import { WorkspaceEdit } from "../exthost/api/classes-core.js"
import type { NsHooks } from "../exthost/api/ns-builders.js"
import type { DocumentsApi } from "../exthost/api/ns-documents.js"
import { buildWorkspace } from "../exthost/api/ns-workspace.js"
import { buildHostFs } from "./host-main.js"

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = URI.file(await mkdtemp(join(tmpdir(), "kamin-moves-"))).fsPath
  roots.push(root)
  const emit = vi.fn()
  let project = "A"
  const fs = buildHostFs(emit, () => project)
  const idle = () => undefined
  const hooks = { workspaceHost: { fs, getFolderPath: idle, onDidChangeFolder: idle,
    config: { onDidChange: idle } } } as unknown as NsHooks
  return { root, emit, switchProject: () => { project = "B" }, ...buildWorkspace(hooks, { list: () => [] } as unknown as DocumentsApi) }
}

it("workspace.fs.rename reports the committed file once to the original project", async () => {
  const { root, fs, emit, switchProject } = await fixture()
  const from = join(root, "before.rs")
  const to = join(root, "after.rs")
  await writeFile(from, "disk")
  const operation = fs.rename(URI.file(from), URI.file(to))
  switchProject()
  await operation
  expect(await readFile(to, "utf8")).toBe("disk")
  expect(emit).toHaveBeenCalledExactlyOnceWith("kamin:fs:moved", expect.objectContaining({ from, to, project: "A" }))
  expect(emit.mock.calls[0]?.[1]).toHaveProperty("undo.index", expect.any(String))
})

it("applyEdit reports a folder move and its inverse, without descendant broadcasts", async () => {
  const { root, applyEdit, emit } = await fixture()
  const a = join(root, "a")
  const b = join(root, "b")
  await mkdir(a)
  await writeFile(join(a, "draft"), "disk")
  for (const [from, to] of [[a, b], [b, a]] as const) {
    const edit = new WorkspaceEdit()
    edit.renameFile(URI.file(from), URI.file(to))
    expect(await applyEdit(edit)).toBe(true)
    expect(await readFile(join(to, "draft"), "utf8")).toBe("disk")
    expect(emit).toHaveBeenCalledExactlyOnceWith("kamin:fs:moved", expect.objectContaining({ from, to }))
    emit.mockClear()
  }
})

it("a collision, a missing source and a no-op publish nothing", async () => {
  const { root, fs, emit } = await fixture()
  const a = URI.file(join(root, "a"))
  const b = URI.file(join(root, "b"))
  await writeFile(a.fsPath, "first")
  await writeFile(b.fsPath, "second")
  await expect(fs.rename(a, b)).rejects.toThrow()
  await expect(fs.rename(URI.file(join(root, "missing")), b)).rejects.toThrow()
  await fs.rename(a, a)
  expect(emit).not.toHaveBeenCalled()
})

it("publishes one committed directory replacement without claiming it can restore an overwritten target", async () => {
  const { root, fs, emit } = await fixture()
  const from = join(root, "from")
  const to = join(root, "to")
  await mkdir(from)
  await mkdir(to)
  await writeFile(join(from, "new"), "new")
  await writeFile(join(to, "old"), "old")
  await fs.rename(URI.file(from), URI.file(to), { overwrite: true })
  expect(await readFile(join(to, "new"), "utf8")).toBe("new")
  expect(emit).toHaveBeenCalledExactlyOnceWith("kamin:fs:moved", { from, to, project: "A" })
})
