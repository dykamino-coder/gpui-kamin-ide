import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { expect, it } from "vitest"
import { testDirectories } from "../test-directories.js"

const tmp = testDirectories()
const BOOT_MS = 30_000
const POLL_MS = 20
const SHELL_MS = 8_000

async function until(file: string): Promise<void> {
  const end = Date.now() + BOOT_MS
  while (!existsSync(file)) {
    if (Date.now() > end) throw new Error("Extension failed to start")
    await wait(POLL_MS)
  }
}

async function exercise(mode: string): Promise<number> {
  const root = tmp()
  const fixture = join(root, "builtin", "writer")
  mkdirSync(fixture, { recursive: true })
  writeFileSync(join(fixture, "package.json"), JSON.stringify({
    publisher: "fixture", name: "writer", version: "1.0.0", main: "extension.cjs", activationEvents: ["*"],
  }))
  const done = join(root, "saved")
  const ready = join(root, "ready")
  writeFileSync(join(fixture, "extension.cjs"), `
    const fs = require("node:fs")
    const mode = ${JSON.stringify(mode)}
    const ready = ${JSON.stringify(ready)}
    const done = ${JSON.stringify(done)}
    exports.activate = () => {
      if (mode === "restart" && !fs.existsSync(done)) {
        void require("vscode").commands.executeCommand("workbench.action.restartExtensionHost")
      } else fs.writeFileSync(ready, "ready")
    }
    exports.deactivate = async () => {
      if (mode === "idle" || fs.existsSync(done)) return
      fs.writeFileSync(done, "begin")
      if (mode === "hung") await new Promise(() => {})
      if (mode === "blocked") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
      await new Promise(resolve => setTimeout(resolve, 1000))
      await fs.promises.appendFile(done, "-end")
    }
  `)
  const host = spawn(process.execPath, [
    "--import", "tsx", resolve("src/kamin-host/kamin-host.ts"),
    `--builtin-dir=${join(root, "builtin")}`, `--data-dir=${root}`,
  ], {
    stdio: ["pipe", "ignore", "pipe"], windowsHide: true,
    env: { ...process.env, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, KAMIN_HOST_TRANSPORT: "stdio" },
  })
  host.stderr.resume()
  const exited = once(host, "exit") as Promise<[number | null]>
  try {
    await until(ready)
    const start = performance.now()
    host.stdin.end()
    const [code] = await Promise.race([exited, wait(SHELL_MS, null, { ref: false }).then(() => [null])])
    const duration = performance.now() - start
    console.info("Host exit", mode, duration, "ms")
    expect(code).toBe(0)
    if (mode !== "idle") expect(readFileSync(done, "utf8")).toBe(
      mode === "hung" || mode === "blocked" ? "begin" : "begin-end",
    )
    return duration
  } finally {
    if (host.exitCode === null) host.kill()
  }
}

it.each(["idle", "save", "restart", "hung", "blocked"])("shuts down real processes (%s)", async mode => {
  expect(await exercise(mode)).toBeLessThan(SHELL_MS)
}, BOOT_MS + SHELL_MS)
