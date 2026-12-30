// The extension keeps a note in memory until the folder event tells it to
// read another one. A command in between must never write A's note into B.
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import type { RpcEndpoint } from "../rpc.js"
import { openSettings } from "../services/config.js"
import { testDirectories } from "../test-directories.js"
import { runExtHostChild } from "./child.js"
import { CHILD_INVOKE, CHILD_STOP, HOST_SEED, MIRROR_WORKSPACE } from "./protocol.js"

vi.mock("./child-crash.js", () => ({ installChildCrashContainment: () => vi.fn() }))
vi.mock("./compiled-code.js", () => ({ keepCompiledCode: vi.fn(), flushCompiledCode: vi.fn() }))
vi.mock("node:fs", { spy: true })
const tmp = testDirectories()
const key = (path: string) => createHash("sha1").update(path).digest("hex").slice(0, 16)

it("publishes the warm settings, storage key and folder event together before a command runs", async () => {
  const dataDir = tmp(), userExtDir = tmp(), builtinDir = tmp()
  const a = join(dataDir, "A"), b = join(dataDir, "B")
  const notes = { [key(a)]: { "audit.reader": { note: "A-only" } }, [key(b)]: { "audit.reader": { note: "B-only" } } }
  const disk = join(dataDir, "workspace-state.json")
  writeFileSync(disk, JSON.stringify({ byFolder: notes }))
  const projects = [a, b].map((folderPath, index) => {
    mkdirSync(join(folderPath, ".vscode"), { recursive: true })
    writeFileSync(join(folderPath, ".vscode", "settings.json"), JSON.stringify({ "demo.test": index, "demo.list": [folderPath === a ? "other" : "one"] }))
    return { id: String(index), folderPath, createdAt: 1 }
  })
  const sessions = projects.map(({ id }) => ({ id, projectId: id, name: id, open: true, createdAt: 1, lastOpened: 1 }))
  const snapshot = { projects, sessions, activeSessionId: "0" }
  const fixture = join(builtinDir, "reader")
  mkdirSync(fixture)
  writeFileSync(join(fixture, "package.json"), JSON.stringify({
    publisher: "audit", name: "reader", version: "1.0.0", main: "extension.cjs", activationEvents: ["*"],
  }))
  writeFileSync(join(fixture, "extension.cjs"), `
    const { commands, workspace } = require("vscode")
    exports.activate = context => {
      const state = context.workspaceState
      let note = state.get("note"), changes = 0, setting
      context.subscriptions.push(workspace.onDidChangeWorkspaceFolders(() => {
        changes++
        note = state.get("note")
        setting = workspace.getConfiguration("demo").get("test")
      }))
      context.subscriptions.push(commands.registerCommand("audit.append", async () => {
        const cfg = workspace.getConfiguration("demo")
        const before = cfg.get("list")
        await cfg.update("list", [...before, "three"], 2)
        return before
      }))
      context.subscriptions.push(commands.registerCommand("audit.save", async () => {
        await state.update("note", note)
        return [workspace.name, changes, setting, note]
      }))
    }`)
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  let mirror!: (event: string, payload: unknown) => void
  const endpoint = {
    call: (method: string) => Promise.resolve(method === HOST_SEED
      ? { dataDir, userExtDir, builtinDir, workspaceFolder: a, sessions: { snapshot, active: sessions[0] } } : []),
    handle: handlers.set.bind(handlers), emit: vi.fn(),
    onEvent: (handler: typeof mirror) => { mirror = handler },
  }
  await runExtHostChild(endpoint as unknown as RpcEndpoint)
  const invoke = handlers.get(CHILD_INVOKE)
  if (!invoke) throw new Error("Missing invoke handler")
  try {
    await vi.waitFor(async () => {
      expect(await invoke("listExtensions")).toContainEqual(expect.objectContaining({ id: "audit.reader", active: true }))
      expect(openSettings.get(b)).toBeDefined()
    })
    vi.mocked(readFileSync).mockClear()
    const settings = join(b, ".vscode", "settings.json")
    const external = { "demo.test": 1, "demo.list": ["one", "two"], "demo.spare": 42 }
    writeFileSync(settings, JSON.stringify(external))
    mirror(MIRROR_WORKSPACE, b)
    const append = invoke("executeCommand", "audit.append")
    const save = invoke("executeCommand", "audit.save")
    expect(readFileSync).not.toHaveBeenCalledWith(settings, "utf8")
    await expect(append).rejects.toThrow("changed on disk")
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual(external)
    expect(await invoke("executeCommand", "audit.append")).toEqual(["one", "two"])
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ ...external, "demo.list": ["one", "two", "three"] })
    expect(JSON.parse(readFileSync(join(a, ".vscode", "settings.json"), "utf8"))).toEqual({
      "demo.test": 0, "demo.list": ["other"],
    })
    expect(await save).toEqual(["B", 1, 1, "B-only"])
  } finally {
    openSettings.follow(null)
    await handlers.get(CHILD_STOP)?.()
  }
  expect(JSON.parse(readFileSync(disk, "utf8")) as unknown).toEqual({ byFolder: notes })
})
