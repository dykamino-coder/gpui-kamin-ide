//! A folder from Explorer opens as a session when the app was not running.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import type * as Promises from "node:fs/promises"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { buildServiceMethods, disposeServices } from "./services/index.js"
import * as sessions from "./services/sessions.js"
import * as workspace from "./services/workspace.js"
import { testDirectories } from "./test-directories.js"

vi.mock("node:fs", { spy: true })
// Drive busy reads with the same virtual clock before and after boot.
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof Promises>()
  const sync = await import("node:fs")
  return { ...fs, readFile: async (path: string, encoding?: BufferEncoding) =>
    encoding ? await fs.readFile(path, encoding) : sync.readFileSync(path) }
})
const tmp = testDirectories()
const fs = await vi.importActual<{ readFileSync: typeof readFileSync }>("node:fs")
afterEach(async () => {
  await disposeServices()
  vi.mocked(readFileSync).mockReset()
  vi.useRealTimers()
})

/** A profile whose last session was in folder "last". */
function profile() {
  const dir = tmp()
  const [last, wanted] = ["last", "wanted"].map(name => join(dir, name)) as [string, string]
  for (const folder of [last, wanted]) mkdirSync(folder)
  writeFileSync(join(dir, "sessions.json"), JSON.stringify({
    projects: [{ id: "p", folderPath: last, createdAt: 1 }],
    sessions: [{ id: "a", name: "A", projectId: "p", createdAt: 1, lastOpened: 1 }],
    activeSessionId: "a", bridgeImported: true,
  }))
  const boot = (openFolderPath: string | null) =>
    buildServiceMethods({ dataDir: dir, legacyWorkspacePath: null, openFolderPath, broadcast: vi.fn() })
  return { dir, last, wanted, boot }
}

it("opens a new session in the launch folder over the restored one", () => {
  const { wanted, boot } = profile()
  boot(wanted)
  expect(sessions.getActiveProjectFolder()).toBe(wanted)
  expect(workspace.getWorkspaceFolder().path).toBe(wanted)
  expect(sessions.listSessions().sessions).toHaveLength(2)
})

it.each([["no folder", () => null], ["a folder that is gone", (dir: string) => join(dir, "gone")]])(
  "keeps the last session with %s", (_name, folder) => {
    const { dir, last, boot } = profile()
    boot(folder(dir))
    expect(sessions.getActiveSession()?.id).toBe("a")
    expect(workspace.getWorkspaceFolder().path).toBe(last)
    expect(sessions.listSessions().sessions).toHaveLength(1)
  })

it.each(["sessions", "workspace"])("opens the folder once when %s.json was busy at the start", async busy => {
  vi.useFakeTimers()
  const { dir, last, wanted, boot } = profile()
  writeFileSync(join(dir, "workspace.json"), JSON.stringify({ path: last }))
  const start = Date.now()
  vi.mocked(readFileSync).mockImplementation((...args) => {
    if (args[0] === join(dir, `${busy}.json`) && Date.now() - start < 2000) throw Object.assign(new Error("busy"), { code: "EBUSY" })
    return fs.readFileSync(...args)
  })
  boot(wanted)
  const seen: (string | undefined)[] = []
  const watching = sessions.onActiveSessionChange(session => { seen.push(session?.id) })
  await vi.advanceTimersByTimeAsync(10_000)
  watching.dispose()
  expect(sessions.getActiveProjectFolder()).toBe(wanted)
  expect(workspace.getWorkspaceFolder().path).toBe(wanted)
  expect(sessions.listSessions().sessions).toHaveLength(2)
  // Listeners end on the session that is active, not on the restored one.
  if (busy === "sessions") expect(seen).toEqual(["a", sessions.getActiveSession()?.id])
})

it("follows the session chosen before the workspace could be read", async () => {
  vi.useFakeTimers()
  const { dir, last, wanted, boot } = profile()
  writeFileSync(join(dir, "workspace.json"), JSON.stringify({ path: last }))
  const start = Date.now()
  vi.mocked(readFileSync).mockImplementation((...args) => {
    if (args[0] === join(dir, "workspace.json") && Date.now() - start < 2000) throw Object.assign(new Error("busy"), { code: "EBUSY" })
    return fs.readFileSync(...args)
  })
  boot(wanted)
  sessions.setActiveSession("a")
  await vi.advanceTimersByTimeAsync(10_000)
  expect(workspace.getWorkspaceFolder().path).toBe(last)
})