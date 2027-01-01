import type * as childProcess from "node:child_process"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { TreeRoot } from "../../../extensions/claude-bridge/packages/host/process-tree.js"
import { forkExtHost, type ParentDeps } from "./parent.js"
import { CHILD_READY, HOST_STOP_MS } from "./protocol.js"

const mocks = vi.hoisted(() => ({ fork: vi.fn(), endProcessTree: vi.fn() }))
vi.mock("node:child_process", async (load) => ({ ...await load<typeof childProcess>(), fork: mocks.fork }))
vi.mock("../../../extensions/claude-bridge/packages/host/process-tree.js", () => ({ endProcessTree: mocks.endProcessTree }))
vi.mock("../incident-log.js", () => ({
  createHostIncidentLogs: () => ({ writeRaw: vi.fn(), writeExtensionExit: vi.fn(), close: vi.fn() }),
}))

class FakeChild extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  connected = true
  stdout = new PassThrough()
  stderr = new PassThrough()
  send = vi.fn()
  kill = vi.fn()
  constructor(readonly pid: number) { super() }
  exit(code: number): void {
    this.exitCode = code
    this.connected = false
    this.emit("exit", code, null)
  }
}

const listen = vi.fn()
const deps = {
  dataDir: "", builtinDir: "", userExtDir: "", broadcast: vi.fn(), request: vi.fn(), fs: {},
  workspace: { getFolderPath: () => null, onChange: listen },
  sessions: { list: vi.fn(), getActive: () => null, onChange: listen, onActiveChange: listen },
  watch: { subscribe: listen },
} as unknown as ParentDeps

const children: FakeChild[] = []
beforeEach(() => {
  vi.useFakeTimers()
  children.length = 0
  mocks.endProcessTree.mockReset().mockResolvedValue({ tree: true, via: "tree" })
  mocks.fork.mockReset().mockImplementation(() => {
    const child = new FakeChild(4000 + children.length)
    children.push(child)
    return child
  })
  vi.spyOn(console, "error").mockImplementation(() => undefined)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

/** A root that says it has exited: nothing is ended through its freed pid. */
const exited = (root: TreeRoot): boolean => root.exitCode != null || root.signalCode != null

it("never ends a process by the pid of a child that has exited", () => {
  const host = forkExtHost(deps)
  children[0]?.exit(1)
  vi.advanceTimersByTime(200)
  expect(children).toHaveLength(2)
  expect(mocks.endProcessTree.mock.calls.map(([root]) => exited(root as TreeRoot))).toEqual([true])
  void host.dispose()
})

it("one notice tells that extensions stopped and then that they run again", () => {
  const shown = (): { id: string; severity: string }[] => vi.mocked(deps.broadcast).mock.calls
    .filter(([channel]) => channel === "kamin:notification:show").map(([, notice]) => notice as { id: string; severity: string })
  vi.mocked(deps.broadcast).mockClear()
  const host = forkExtHost(deps)
  const ready = { kind: "evt", channel: CHILD_READY, payload: null }
  children[0]?.emit("message", ready)
  expect(shown()).toEqual([])
  children[0]?.exit(1)
  expect(shown().map(n => n.severity)).toEqual(["error"])
  vi.advanceTimersByTime(200)
  children[1]?.emit("message", ready)
  expect(shown().map(n => n.severity)).toEqual(["error", "info"])
  expect(new Set(shown().map(n => n.id)).size).toBe(1)
  void host.dispose()
})

it("ends the tree of a child that is still running", async () => {
  const stopping = forkExtHost(deps).dispose()
  expect(mocks.endProcessTree).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(HOST_STOP_MS)
  await stopping
  const root = mocks.endProcessTree.mock.lastCall?.[0] as TreeRoot
  expect(root.pid).toBe(4000)
  expect(exited(root)).toBe(false)
})
