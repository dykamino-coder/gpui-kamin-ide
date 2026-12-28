// No change may fall between the walk of a project and the start of its watch.
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { findWarmSearch } from "../../../extensions/claude-bridge/packages/host/search-binary.js"
import type * as treeWatcherModule from "../../../extensions/claude-bridge/packages/host/tree-watcher.js"
import type { TreeSaid, TreeWanted } from "../../../extensions/claude-bridge/packages/host/tree-watcher.js"
import { testDirectories } from "../test-directories.js"
import { applyFsEventBatch, clearIndex, getIndex, initIndexCacheDir } from "./file-index.js"
import { addEventSink, stopWorkspaceWatch } from "./watcher.js"
import { onWorkspaceChanged } from "./workspace-index.js"

const mocks = vi.hoisted((): { watcher: unknown } => ({ watcher: null }))
vi.mock("../../../extensions/claude-bridge/packages/host/tree-watcher.js", async original => ({
  ...await original<typeof treeWatcherModule>(), treeWatcher: () => mocks.watcher,
}))

const tmp = testDirectories()
let root: string
let unsubscribe: () => void
beforeEach(() => {
  root = tmp()
  initIndexCacheDir(tmp())
  mocks.watcher = null
  writeFileSync(join(root, "a.ts"), "x")
  unsubscribe = addEventSink((_batch, index) => { void applyFsEventBatch(index) })
})
afterEach(() => {
  unsubscribe()
  stopWorkspaceWatch()
  clearIndex()
})

const names = () => getIndex().map(file => file.rel).sort()
const indexed = (...expected: string[]) => vi.waitFor(() => { expect(names()).toEqual(expected) }, { timeout: 9000 })
const pause = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms) })
/** A watch that begins when the test says so. */
function standIn(): (said: TreeSaid) => void {
  let tell: (said: TreeSaid) => void = () => undefined
  mocks.watcher = {
    watch: (_root: string, _wanted: TreeWanted, heard: typeof tell) => {
      tell = heard
      return { ask: () => undefined, close: () => undefined }
    },
  }
  return said => { tell(said) }
}

// Linux watches with a delay and compares the project once when the watch begins.
it.skipIf(process.platform === "linux")("has a file that was made before the watch began", async () => {
  const tell = standIn()
  const opened = onWorkspaceChanged(root)
  await pause(200)
  writeFileSync(join(root, "early.ts"), "x")
  tell({ event: "ready" })
  await opened
  expect(names()).toEqual(["a.ts", "early.ts"])
})

it.skipIf(process.platform === "linux")("opens the project when the watch does not begin, and compares it later", async () => {
  const tell = standIn()
  await onWorkspaceChanged(root)
  expect(names()).toEqual(["a.ts"])
  writeFileSync(join(root, "early.ts"), "x")
  tell({ event: "ready" })
  await indexed("a.ts", "early.ts")
})

it("has a file made right after the opening when this process watches", async () => {
  const started = performance.now()
  await onWorkspaceChanged(root)
  expect(performance.now() - started).toBeLessThan(900)
  writeFileSync(join(root, "early.ts"), "x")
  await indexed("a.ts", "early.ts")
}, 15_000)

const binary = process.platform === "win32" ? findWarmSearch() : null
it.runIf(binary)("has the files made during the opening with the real process", async () => {
  const { TreeWatcher } = await vi.importActual<typeof treeWatcherModule>("../../../extensions/claude-bridge/packages/host/tree-watcher.js")
  const trees = new TreeWatcher(binary ?? "")
  mocks.watcher = trees
  const expected = ["a.ts"]
  const opened = onWorkspaceChanged(root)
  for (let i = 10; i < 60; i++) {
    writeFileSync(join(root, `n${String(i)}.ts`), "x")
    expected.push(`n${String(i)}.ts`)
    await pause(5)
  }
  await opened
  await indexed(...expected)
  stopWorkspaceWatch()
  await vi.waitFor(() => { expect(trees.process).toBeNull() })
}, 20_000)