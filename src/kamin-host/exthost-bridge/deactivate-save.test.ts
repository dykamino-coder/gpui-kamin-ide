import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import type * as Promises from "node:fs/promises"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import type { RpcEndpoint } from "../rpc.js"
import { deferred, testDirectories } from "../test-directories.js"
import { runExtHostChild } from "./child.js"
import { CHILD_DRAINING, CHILD_STOP, HOST_SEED } from "./protocol.js"

vi.mock("./child-crash.js", () => ({ installChildCrashContainment: () => vi.fn() }))
vi.mock("./compiled-code.js", () => ({ keepCompiledCode: vi.fn(), flushCompiledCode: vi.fn() }))
vi.mock("node:fs/promises", { spy: true })
const fs = await vi.importActual<typeof Promises>("node:fs/promises")
const tmp = testDirectories()

it("attempts the last deactivation edit even if the write it joined failed", async () => {
  const dataDir = tmp(), userExtDir = tmp(), builtinDir = tmp()
  const fixture = join(builtinDir, "reader")
  const state = join(dataDir, "global-state.json")
  const writing = join(dataDir, "writing"), finished = join(dataDir, "finished")
  mkdirSync(fixture)
  writeFileSync(state, JSON.stringify({ byExt: { "audit.reader": { value: "persisted" } } }))
  writeFileSync(join(fixture, "package.json"), JSON.stringify({
    publisher: "audit", name: "reader", version: "1.0.0", main: "extension.cjs", activationEvents: ["*"],
  }))
  writeFileSync(join(fixture, "extension.cjs"), `
    const fs = require("node:fs")
    let store
    exports.activate = context => {
      store = context.globalState
      fs.writeFileSync(${JSON.stringify(join(dataDir, "active"))}, "")
    }
    exports.deactivate = async () => {
      await store.update("value", "intermediate")
      for (let i = 0; i < 150 && !fs.existsSync(${JSON.stringify(writing)}); i++) await new Promise(done => setTimeout(done, 10))
      await store.update("value", "last")
      fs.writeFileSync(${JSON.stringify(finished)}, "")
    }`)
  const seed = { dataDir, userExtDir, builtinDir, workspaceFolder: null,
    sessions: { snapshot: { projects: [], sessions: [], activeSessionId: null }, active: null } }
  const handlers = new Map<string, (reason: string) => Promise<unknown>>()
  const emit = vi.fn()
  await runExtHostChild({
    call: (method: string) => Promise.resolve(method === HOST_SEED ? seed : []),
    handle: handlers.set.bind(handlers), emit, onEvent: vi.fn(),
  } as unknown as RpcEndpoint)
  await vi.waitFor(() => { expect(existsSync(join(dataDir, "active"))).toBe(true) })
  const release = deferred<undefined>()
  const attempts: string[] = []
  vi.mocked(writeFile).mockImplementation(async (...args) => {
    if (typeof args[0] === "string" && args[0].startsWith(`${state}.`) && typeof args[1] === "string") {
      attempts.push(args[1])
      if (attempts.length === 1) {
        writeFileSync(writing, "")
        await release.promise
        throw Object.assign(new Error("first write refused"), { code: "EIO" })
      }
    }
    await fs.writeFile(...args)
  })
  const stop = handlers.get(CHILD_STOP)?.("closed")
  try {
    await vi.waitFor(() => { expect(existsSync(finished)).toBe(true) })
    await vi.waitFor(() => { expect(emit).toHaveBeenCalledWith(CHILD_DRAINING, null) })
  } finally {
    release.resolve(undefined)
  }
  expect(await stop).toBe(true)
  expect(attempts).toEqual([expect.stringContaining("intermediate"), expect.stringContaining("last")])
  expect(readFileSync(state, "utf8")).toBe(attempts[1])
})
