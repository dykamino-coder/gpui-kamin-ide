// Exercise the actual shell handlers with isolated stores and no child process.
import { afterEach, expect, it, vi } from "vitest"
import type { ExtHost } from "../exthost/index.js"
import { buildInvokeTable } from "./exthost-bridge/child-invoke.js"
import { exthostMethods } from "./exthost-bridge/parent-methods.js"
import { listDocs, onDocClose, openFromDisk } from "./services/documents.js"
import { getActiveEditor, setActiveEditor } from "./services/editors.js"
import { buildServiceMethods, type Handler } from "./services/index.js"
import { deleteSession, initSessions, listSessions, newNoFolderSession } from "./services/sessions.js"
import { testDirectories } from "./test-directories.js"

const tmp = testDirectories()
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function handler(methods: Map<string, Handler>, name: string) {
  const fn = methods.get(name)
  if (!fn) throw new Error(name)
  return fn
}

function bridge() {
  const table = new Map(Object.entries(buildInvokeTable({} as ExtHost, x => x)))
  const invoke = async <T,>(method: string, ...args: unknown[]) => await handler(table, method)(...args) as T
  const methods = new Map(exthostMethods({ invoke, dispose: vi.fn() }, tmp()))
  return {
    open: handler(methods, "kamin:doc:open"), close: handler(methods, "kamin:doc:close"),
    save: handler(methods, "kamin:doc:save"),
  }
}

it("releases the text of discarded tabs when the shell reports their removal", async () => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  initSessions(dir, vi.fn())
  const { open, close } = bridge()
  const owners = []
  for (let i = 0; i < 50; i++) {
    const { id } = newNoFolderSession()
    const uri = `/file-${i}`
    await open({ uri, languageId: "txt", content: "x".repeat(1_000_000), version: 1 }, id)
    owners.push({ uri, id })
    deleteSession(id)
  }
  const bytes = () => listDocs().reduce((sum, doc) => sum + Buffer.byteLength(doc.content), 0)
  expect(bytes()).toBe(50_000_000)
  for (const { uri, id } of owners) await close(uri, id)
  expect(bytes()).toBe(0)
})

it("keeps the editor until the last owner closes, including after refreshes", async () => {
  const { open, close } = bridge()
  const doc = { uri: "/shared", languageId: "ts", version: 1, content: "text" }
  const closed = vi.fn()
  const unsubscribe = onDocClose(closed)
  try {
    openFromDisk(doc)
    await open(doc, "a")
    openFromDisk({ ...doc, content: "stale" })
    expect(listDocs()).toEqual([doc])
    await open(doc, "b")
    await open(doc, "b")
    setActiveEditor(doc.uri)
    await close(doc.uri, "a")
    await close(doc.uri, "a")
    expect(getActiveEditor()).toBe(doc.uri)
    expect(listDocs()).toEqual([doc])
    expect(closed).not.toHaveBeenCalled()
    await close(doc.uri, "b")
    expect(getActiveEditor()).toBeNull()
    expect(listDocs()).toEqual([])
    expect(closed).toHaveBeenCalledOnce()
    await open(doc)
    await open(doc)
    await close(doc.uri)
    expect(listDocs()).toEqual([])
  } finally { unsubscribe() }
})

it("orders same-path requests across delays and propagates failures without blocking other paths", async () => {
  let reject!: (err: Error) => void
  const first = new Promise<void>((_, fail) => { reject = fail })
  const invoke = vi.fn().mockReturnValueOnce(first).mockResolvedValue(undefined)
  const methods = new Map(exthostMethods({ invoke, dispose: vi.fn() }, tmp()))
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const open = handler(methods, "kamin:doc:open")
  const close = handler(methods, "kamin:doc:close")
  const pending = open({ uri: "/a" })
  const next = close("/a")
  await close("/b")
  const count = invoke.mock.calls.length
  reject(new Error("refused"))
  await expect(pending).rejects.toThrow("refused")
  await next
  expect(count).toBe(2)
  expect(invoke.mock.calls.at(-1)?.[1]).toBe("/a")
  expect(error).toHaveBeenCalled()
})

it("keeps broadcasts and legacy replies but bounds opt-in session replies", () => {
  const dataDir = tmp()
  vi.stubEnv("APPDATA", dataDir)
  const broadcast = vi.fn()
  const methods = buildServiceMethods({ dataDir, legacyWorkspacePath: null, broadcast })
  const save = handler(methods, "kamin:sessions:setState")
  const pin = handler(methods, "kamin:sessions:setPinned")
  const { id } = newNoFolderSession()
  for (let i = 1; i < 20; i++) newNoFolderSession()
  broadcast.mockClear()
  let bytes = 0
  for (let i = 1; i <= 20; i++) {
    const value = save(id, {}, "ack")
    bytes += Buffer.byteLength(JSON.stringify({ kind: "res", id: i, ok: true, value }))
  }
  expect(broadcast).toHaveBeenCalledTimes(20)
  expect(bytes).toBe(891)
  expect(pin(id, true, "ack")).toBe(true)
  expect(pin(id, false)).toEqual(listSessions())
  expect(save(id, {})).toEqual(listSessions())
  expect(broadcast.mock.calls.at(-1)?.[1]).toMatchObject({ delta: { id, row: { pinned: false } } })
  expect(handler(methods, "kamin:sessions:rename")(id, "new", "ack")).toBe(true)
  expect(handler(methods, "kamin:sessions:setColor")(id, null, "ack")).toBe(true)
  expect(handler(methods, "kamin:sessions:reorder")(id, null, "ack")).toBe(true)
  deleteSession(id)
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
  expect(() => save(id, {}, "ack")).toThrow()
  expect(() => pin(id, true, "ack")).toThrow()
  expect(error).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(save(id, {}))).not.toContain(id)
})

it("preserves owner and version through both sides of the save relay", async () => {
  const { open, save, close } = bridge()
  const doc = { uri: "/relay", languageId: "txt", content: "test", dirty: true, complete: true, version: 3 }
  await open(doc, "tab")
  try {
    await save(doc.uri, "tab", 2)
    await save(doc.uri, "other", 3)
    expect(listDocs()).toEqual([{ ...doc, owner: "tab" }])
    await save(doc.uri, "tab", 3)
    expect(listDocs()).toEqual([{ ...doc, owner: "tab", dirty: false }])
  } finally { await close(doc.uri, "tab") }
})
