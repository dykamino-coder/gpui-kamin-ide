// INC-2026-0055: a refused write to the parent's IPC channel once surfaced as an
// uncaught exception of the extension host, and the posts it carried got no
// outcome. A real child process whose channel really closes shows both ends.
import { type ChildProcess, fork } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, expect, it } from "vitest"

const here = (file: string): string => JSON.stringify(pathToFileURL(resolve(import.meta.dirname, file)).href)
const ACK_DEADLINE_MS = 10_000

const CHILD = `
import { mock } from "node:test"
import { openChildPort } from ${here("port.ts")}
import { RpcEndpoint } from ${here("rpc.ts")}
import { childBroadcast } from ${here("exthost-bridge/broadcast.ts")}
import { WebviewPostQueue } from ${here("../exthost/api/webview-post-queue.ts")}
const alive = setInterval(() => {}, 1000)
const say = (line) => process.stdout.write(line + "\\n")
process.on("uncaughtException", (error) => { say("uncaught " + error.message) })
mock.timers.enable({ apis: ["setTimeout"] })
const queue = new WebviewPostQueue(childBroadcast(new RpcEndpoint(openChildPort())))
process.once("disconnect", async () => {
  const posts = [1, 2, 3].map((n) => queue.enqueue("view", { n }))
  for (let turn = 0; turn < 20; turn++) await new Promise((r) => setImmediate(r))
  mock.timers.tick(${String(ACK_DEADLINE_MS)})
  say("posts " + JSON.stringify(await Promise.all(posts)))
  say("connected " + process.connected)
  clearInterval(alive)
})
say("ready")
`

const until = async (done: () => boolean): Promise<void> => {
  while (!done()) await new Promise((next) => { setTimeout(next, 5) })
}

let dir = ""
let child: ChildProcess | null = null
afterEach(() => {
  child?.kill()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

it("a host whose IPC channel closed keeps running and tells every post it was not delivered", async () => {
  dir = mkdtempSync(join(tmpdir(), "inc-0055-"))
  const entry = join(dir, "child.mts")
  writeFileSync(entry, CHILD)
  const forked: ChildProcess = fork(entry, [], {
    execArgv: ["--import", import.meta.resolve("tsx")],
    env: { ...process.env, KAMIN_HOST_TRANSPORT: "" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  })
  child = forked
  let out = ""
  let err = ""
  forked.stderr?.on("data", (d: Buffer) => { err += d.toString() })
  forked.stdout?.on("data", (d: Buffer) => {
    out += d.toString()
    if (out.includes("ready") && forked.connected) forked.disconnect()
  })
  // A disconnected child reports its exit but no "close": wait for its output too.
  await once(forked, "exit")
  await until(() => forked.stdout?.readableEnded === true && forked.stderr?.readableEnded === true)

  expect(out.trim().split("\n"), err).toEqual(["ready", "posts [false,false,false]", "connected false"])
  expect(err).toContain("kamin-host: IPC send failed")
  expect(forked.exitCode).toBe(0)
}, 60_000)