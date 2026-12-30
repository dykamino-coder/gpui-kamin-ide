//! Boot a real fixture extension only after parent and child reads recover.
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import type * as Promises from "node:fs/promises"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { JsonStore } from "../json-store.js"
import type { RpcEndpoint } from "../rpc.js"
import { buildServiceMethods, disposeServices } from "../services/index.js"
import { onSessionsChange, sessionsAvailable } from "../services/sessions.js"
import { testDirectories } from "../test-directories.js"
import { runExtHostChild } from "./child.js"
import { HOST_SEED, MIRROR_SESSIONS } from "./protocol.js"

vi.mock("node:fs", { spy: true })
// Drive busy reads with the same virtual clock before and after boot.
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof Promises>()
  const sync = await import("node:fs")
  return { ...fs, readFile: async (path: string, encoding?: BufferEncoding) =>
    encoding ? await fs.readFile(path, encoding) : sync.readFileSync(path) }
})
vi.mock("./child-crash.js", () => ({ installChildCrashContainment: () => vi.fn() }))
vi.mock("./compiled-code.js", () => ({ keepCompiledCode: vi.fn(), flushCompiledCode: vi.fn() }))
const tmp = testDirectories()
const fs = await vi.importActual<{ readFileSync: typeof readFileSync }>("node:fs")
afterEach(async () => {
  await disposeServices()
  vi.mocked(readFileSync).mockReset()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it("waits for busy sessions and secrets before activating exactly once", async () => {
  const dataDir = tmp()
  vi.stubEnv("APPDATA", dataDir)
  const userExtDir = tmp()
  const fixture = join(userExtDir, "reader")
  mkdirSync(fixture)
  const output = join(fixture, "result")
  writeFileSync(join(fixture, "package.json"), JSON.stringify({
    publisher: "audit", name: "reader", version: "1.0.0", main: "extension.cjs", activationEvents: ["*"],
  }))
  writeFileSync(join(fixture, "extension.cjs"), `
    const { sessions } = require("kaminide")
    exports.activate = async context => {
      const name = sessions.all[0].name
      const key = await context.secrets.get("sample")
      require("node:fs").appendFileSync(${JSON.stringify(output)}, name + "-" + key)
    }
  `)
  const sessions = join(dataDir, "sessions.json")
  const secrets = join(dataDir, "secrets.json")
  writeFileSync(sessions, JSON.stringify({
    projects: [{ id: "p", folderPath: null, createdAt: 1 }], activeSessionId: null, bridgeImported: true,
    sessions: [{ id: "s", projectId: "p", name: "original", createdAt: 1, lastOpened: 1 }],
  }))
  writeFileSync(secrets, JSON.stringify({ byExt: { "audit.reader": { sample: "fixture" } } }))
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  const start = Date.now()
  vi.mocked(readFileSync).mockImplementation((...args) => {
    if ((args[0] === sessions || args[0] === secrets) && Date.now() - start < 2000) {
      throw Object.assign(new Error("busy"), { code: "EBUSY" })
    }
    return fs.readFileSync(...args)
  })
  const methods = buildServiceMethods({ dataDir, legacyWorkspacePath: null, broadcast: vi.fn() })
  expect(sessionsAvailable()).toBe(false)
  const emit = vi.fn()
  const endpoint = {
    call: (method: string) => Promise.resolve(method === HOST_SEED
      ? { dataDir, userExtDir, builtinDir: tmp(), workspaceFolder: null, sessions: { snapshot: null, active: null } }
      : []),
    emit, handle: vi.fn(),
    onEvent: (fn: (key: string, value: unknown) => void) => onSessionsChange(snap => { fn(MIRROR_SESSIONS, snap) }),
  }
  const pending = runExtHostChild(endpoint as unknown as RpcEndpoint)
  await vi.advanceTimersByTimeAsync(1900)
  expect(methods.get("kamin:workspace:get")?.()).toEqual({ path: null })
  expect(JSON.stringify(emit.mock.calls)).toContain("Waiting")
  expect(existsSync(output)).toBe(false)
  await vi.advanceTimersByTimeAsync(4000)
  await pending
  vi.useRealTimers()
  await vi.waitFor(() => { expect(fs.readFileSync(output, "utf8")).toBe("original-fixture") })
})

it("removes only old temporary files of this store", () => {
  const dir = tmp()
  const uuid = randomUUID()
  const old = [`sessions.json.${uuid}.tmp`, `sessions.json.previous.${uuid}`]
  const unrelated = [`sessions.json.${uuid}.tmp.bak`, "sessions.json.personal.tmp", `other.json.${uuid}.tmp`]
  for (const name of [...old, ...unrelated]) {
    const path = join(dir, name)
    writeFileSync(path, "fixture")
    utimesSync(path, 1, 1)
  }
  const recent = join(dir, `sessions.json.${randomUUID()}.tmp`)
  writeFileSync(recent, "recent")
  new JsonStore(dir, "sessions", {})
  for (const name of old) expect(existsSync(join(dir, name))).toBe(false)
  for (const name of unrelated) expect(existsSync(join(dir, name))).toBe(true)
  expect(existsSync(recent)).toBe(true)
})

it("an unavailable optional workspace directory does not disable startup extensions", async () => {
  const dataDir = tmp()
  const userExtDir = tmp()
  const fixture = join(userExtDir, "independent")
  const output = join(fixture, "active")
  mkdirSync(fixture)
  writeFileSync(join(dataDir, "workspaceStorage"), "blocked")
  writeFileSync(join(fixture, "package.json"), JSON.stringify({
    publisher: "audit", name: "independent", version: "1.0.0", main: "extension.cjs", activationEvents: ["*"],
  }))
  writeFileSync(join(fixture, "extension.cjs"), 'exports.activate = () => require("node:fs").writeFileSync(__dirname + "/active", "yes")')
  const seed = { dataDir, userExtDir, builtinDir: tmp(), workspaceFolder: tmp(),
    sessions: { snapshot: { projects: [], sessions: [], activeSessionId: null }, active: null } }
  const endpoint = {
    call: (method: string) => Promise.resolve(method === HOST_SEED ? seed : []),
    emit: vi.fn(), handle: vi.fn(), onEvent: vi.fn(),
  }
  await runExtHostChild(endpoint as unknown as RpcEndpoint)
  await vi.waitFor(() => { expect(existsSync(output)).toBe(true) })
  expect(fs.readFileSync(join(dataDir, "workspaceStorage"), "utf8")).toBe("blocked")
})
