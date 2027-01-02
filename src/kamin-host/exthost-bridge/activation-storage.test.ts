//! Boot a real fixture extension only after parent and child reads recover.
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { JsonStore } from "../json-store.js"
import type { RpcEndpoint } from "../rpc.js"
import { buildServiceMethods, disposeServices } from "../services/index.js"
import { listSessions, onSessionsChange, renameSession, sessionsAvailable } from "../services/sessions.js"
import { testDirectories } from "../test-directories.js"
import { runExtHostChild } from "./child.js"
import { HOST_SEED, MIRROR_SESSIONS } from "./protocol.js"

vi.mock("node:fs", { spy: true })
vi.mock("./child-crash.js", () => ({ installChildCrashContainment: () => vi.fn() }))
vi.mock("./compiled-code.js", () => ({ keepCompiledCode: vi.fn(), flushCompiledCode: vi.fn() }))
const tmp = testDirectories()
const fs = await vi.importActual<{ readFileSync: typeof readFileSync }>("node:fs")
afterEach(async () => {
  vi.useRealTimers()
  await disposeServices()
  vi.mocked(readFileSync).mockReset()
  vi.unstubAllEnvs()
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
      sessions.onDidChangeSessions(() => {
        require("node:fs").appendFileSync(${JSON.stringify(output)}, ":" + sessions.all[0].name)
      })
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
  let deliver!: (key: string, value: unknown) => void
  let drop = false
  const endpoint = {
    call: (method: string) => Promise.resolve(method === HOST_SEED
      ? { dataDir, userExtDir, builtinDir: tmp(), workspaceFolder: null, sessions: { snapshot: null, active: null } }
      : []),
    emit, handle: vi.fn(),
    onEvent: (fn: (key: string, value: unknown) => void) => {
      deliver = fn
      return onSessionsChange((_, frame) => { if (!drop) fn(MIRROR_SESSIONS, frame) })
    },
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
  renameSession("s", "first")
  drop = true
  renameSession("s", "missed")
  drop = false
  renameSession("s", "gap")
  renameSession("s", "latest")
  expect(emit.mock.calls.filter(([key]) => key === MIRROR_SESSIONS)).toEqual([[MIRROR_SESSIONS, null]])
  deliver(MIRROR_SESSIONS, listSessions())
  renameSession("s", "next")
  expect(fs.readFileSync(output, "utf8")).toBe("original-fixture:first:latest:next")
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
