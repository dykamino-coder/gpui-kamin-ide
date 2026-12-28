// The watch of the project held by another process: with a stand-in on every
// system, and with the real program on Windows when KAMIN_SEARCH_PATH names one.
import { mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { findWarmSearch } from "../../../extensions/claude-bridge/packages/host/search-binary.js"
import type * as treeWatcherModule from "../../../extensions/claude-bridge/packages/host/tree-watcher.js"
import type { TreeSaid, TreeWanted } from "../../../extensions/claude-bridge/packages/host/tree-watcher.js"
import { testDirectories } from "../test-directories.js"
import { applyFsEventBatch, clearIndex, ensureIndex, getIndex, initIndexCacheDir } from "./file-index.js"
import { addEventSink, type FsEvent, stopWorkspaceWatch, watchWorkspace } from "./watcher.js"

const mocks = vi.hoisted((): { watcher: unknown } => ({ watcher: null }))
vi.mock("../../../extensions/claude-bridge/packages/host/tree-watcher.js", async original => ({
  ...await original<typeof treeWatcherModule>(), treeWatcher: () => mocks.watcher,
}))

const tmp = testDirectories()
let root: string
let events: FsEvent[]
let unsubscribe: () => void
beforeEach(async () => {
  root = tmp()
  initIndexCacheDir(tmp())
  writeFileSync(join(root, "a.ts"), "old")
  await ensureIndex(root)
  events = []
  unsubscribe = addEventSink((batch, index) => {
    events.push(...batch)
    void applyFsEventBatch(index)
  })
})
afterEach(() => {
  unsubscribe()
  stopWorkspaceWatch()
  clearIndex()
  vi.restoreAllMocks()
})

const heard = (...expected: [FsEvent["kind"], string][]) => vi.waitFor(() => {
  expect(events.map(({ kind, path }) => [kind, path])).toEqual(expected.map(([kind, name]) => [kind, join(root, name)]))
}, { timeout: 5000 })
const indexed = (...names: string[]) => vi.waitFor(() => {
  expect(getIndex().map(file => file.rel).sort()).toEqual(names)
}, { timeout: 5000 })

function standIn() {
  const closed = vi.fn()
  let tell: (said: TreeSaid) => void = () => undefined
  let wanted: TreeWanted | undefined
  mocks.watcher = {
    watch: (_root: string, asked: TreeWanted, heardBy: typeof tell) => {
      wanted = asked
      tell = heardBy
      return { ask: () => undefined, close: closed }
    },
  }
  void watchWorkspace(root)
  tell({ event: "ready" })
  return { tell: (said: TreeSaid) => { tell(said) }, wanted, closed }
}

it("takes the paths of the other process as the events of the system", async () => {
  const { tell, wanted, closed } = standIn()
  expect(wanted).toMatchObject({ names: [""], list: true })
  expect(wanted?.skip).toEqual(expect.arrayContaining(["node_modules", "target", "coverage"]))
  writeFileSync(join(root, "new.ts"), "new")
  tell({ event: "changed", kinds: "rcr", paths: ["new.ts", "a.ts", "gone.ts"] })
  await heard(["add", "new.ts"], ["change", "a.ts"], ["unlink", "gone.ts"], ["unlinkDir", "gone.ts"])
  await indexed("a.ts", "new.ts")
  stopWorkspaceWatch()
  expect(closed).toHaveBeenCalledOnce()
})

it.each([["lost events", { event: "lost" }], ["a new start of the process", { event: "ready" }]] as const)(
  "compares the whole project once after %s", async (_name, said) => {
    const { tell } = standIn()
    writeFileSync(join(root, "missed.ts"), "x")
    tell(said)
    await indexed("a.ts", "missed.ts")
    await heard(["add", "missed.ts"])
  })

it("watches in this process when the other one gave up", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  standIn().tell({ event: "failed", why: "it ended" })
  expect(warned).toHaveBeenCalledOnce()
  writeFileSync(join(root, "later.ts"), "x")
  await indexed("a.ts", "later.ts")
})

const binary = process.platform === "win32" ? findWarmSearch() : null
it.runIf(binary)("follows the project through the real process and leaves it free", async () => {
  const { TreeWatcher } = await vi.importActual<typeof treeWatcherModule>("../../../extensions/claude-bridge/packages/host/tree-watcher.js")
  const trees = new TreeWatcher(binary ?? "")
  let ready: () => void = () => undefined
  const watching = new Promise<void>(resolve => { ready = resolve })
  mocks.watcher = {
    watch: (dir: string, wanted: TreeWanted, tell: (said: TreeSaid) => void) =>
      trees.watch(dir, wanted, said => { tell(said); ready() }),
  }
  void watchWorkspace(root)
  await watching
  const kinds = async (name: string, ...expected: FsEvent["kind"][]) => {
    await vi.waitFor(() => { expect(events.filter(e => e.path === join(root, name)).map(e => e.kind)).toEqual(expect.arrayContaining(expected)) }, { timeout: 5000 })
    events.length = 0
  }
  mkdirSync(join(root, "build"))
  for (let i = 0; i < 50; i++) writeFileSync(join(root, "build", `${String(i)}.o`), "x")
  mkdirSync(join(root, "src"))
  writeFileSync(join(root, "src", "b.ts"), "new")
  await kinds(join("src", "b.ts"), "add")
  writeFileSync(join(root, "a.ts"), "longer text")
  await kinds("a.ts", "change")
  await vi.waitFor(() => { expect(getIndex().find(file => file.rel === "a.ts")?.size).toBe(11) })
  renameSync(join(root, "src"), join(root, "lib"))
  await indexed("a.ts", "lib/b.ts")
  unlinkSync(join(root, "a.ts"))
  await kinds("a.ts", "unlink")
  await indexed("lib/b.ts")
  expect(events.some(e => e.path.includes("build"))).toBe(false)
  renameSync(root, `${root}-moved`)
  await indexed()
  renameSync(`${root}-moved`, root)
  await indexed("lib/b.ts")
  rmSync(join(root, "lib"), { recursive: true })
  await indexed()
  stopWorkspaceWatch()
  await vi.waitFor(() => { expect(trees.process).toBeNull() })
}, 30_000)