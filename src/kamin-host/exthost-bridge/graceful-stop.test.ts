import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as wait } from "node:timers/promises"
import { expect, it } from "vitest"
import { WebSocket } from "ws"
import { EVT_LEAVING } from "../protocol.js"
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

async function exercise(mode: string, leaving?: string): Promise<number> {
  const root = tmp()
  const fixture = join(root, "builtin", "writer")
  mkdirSync(fixture, { recursive: true })
  writeFileSync(join(fixture, "package.json"), JSON.stringify({
    publisher: "fixture", name: "writer", version: "1.0.0", main: "extension.cjs", activationEvents: ["*"],
  }))
  const done = join(root, "saved")
  const ready = join(root, "ready")
  const sessions = join(root, "sessions.json")
  const attempts = join(root, "attempts")
  const preload = join(root, "fail-first.cjs")
  const before = mode === "before" || mode === "recover"
  const sessionEdit = before || ["late", "persistent", "edge", "pair"].includes(mode)
  if (sessionEdit) {
    writeFileSync(sessions, JSON.stringify({
      projects: [{ id: "project", createdAt: 1 }],
      sessions: [{ id: "demo", name: "persisted", projectId: "project", open: true, createdAt: 1, lastOpened: 1 }],
      activeSessionId: "demo", bridgeImported: true,
    }))
    writeFileSync(preload, `
      const fs = require("node:fs")
      const write = fs.promises.writeFile
      const attempts = ${JSON.stringify(attempts)}
      fs.promises.writeFile = async (file, bytes, ...rest) => {
        if (String(file).startsWith(${JSON.stringify(`${sessions}.`)}) &&
            String(file).endsWith(".tmp") && ["interim", "last"].includes(JSON.parse(bytes).sessions[0].name)) {
          fs.appendFileSync(attempts, "x")
          const mode = ${JSON.stringify(mode)}
          const refuse = mode === "recover" ? !fs.existsSync(${JSON.stringify(done)})
            : mode === "persistent" || (mode !== "edge" && mode !== "pair" && fs.statSync(attempts).size === 1)
          if (refuse) throw Object.assign(Error("refused"), { code: "EIO" })
          if (mode === "pair") await new Promise(resolve => setTimeout(resolve, 4000))
          if (mode === "before" || mode === "edge")
            await new Promise(resolve => setTimeout(resolve, mode === "edge" ? 7350 : 4400))
        }
        return write(file, bytes, ...rest)
      }
      require("node:module").syncBuiltinESMExports()
    `)
  }
  writeFileSync(join(fixture, "extension.cjs"), `
    const fs = require("node:fs")
    const mode = ${JSON.stringify(mode)}
    const ready = ${JSON.stringify(ready)}
    const done = ${JSON.stringify(done)}
    const edit = () => require("kaminide").sessions.updateSession("demo", { name: "last", pinned: true })
    exports.activate = context => {
      if (${before}) return edit().then(row => fs.writeFileSync(ready, JSON.stringify(row)))
      if (mode === "panel") {
        const { window, commands } = require("vscode")
        context.subscriptions.push(window.registerWebviewViewProvider("fixture.view", { resolveWebviewView() {} }))
        context.subscriptions.push(window.registerWebviewPanelSerializer("fixture.panel", {
          async deserializeWebviewPanel(panel) { fs.appendFileSync(done, "-" + panel.title) }
        }))
        if (fs.existsSync(done)) fs.writeFileSync(ready, "ready")
        else {
          context.subscriptions.push(window.createWebviewPanel("fixture.panel", "end", 1))
          context.subscriptions.push({ dispose() { fs.writeFileSync(done, "begin") } })
          void commands.executeCommand("workbench.action.restartExtensionHost")
        }
        return
      }
      if (mode === "restart" && !fs.existsSync(done)) {
        void require("vscode").commands.executeCommand("workbench.action.restartExtensionHost")
      } else fs.writeFileSync(ready, "ready")
    }
    if (mode !== "panel") exports.deactivate = async () => {
      if (mode === "idle" || fs.existsSync(done)) return
      if (${before}) {
        await new Promise(resolve => setTimeout(resolve, mode === "before" ? 4000 : 90))
        return fs.writeFileSync(done, "disk available")
      }
      if (mode === "pair") {
        const row = await require("kaminide").sessions.updateSession("demo", { name: "interim", pinned: false })
        if (row.name !== "interim" || row.pinned) throw Error("First rename failed")
        await new Promise(resolve => setTimeout(resolve, 70))
      }
      if (${sessionEdit}) return fs.writeFileSync(done, JSON.stringify(await edit()))
      fs.writeFileSync(done, "begin")
      if (mode === "reason") return fs.writeFileSync(done, String(require("kaminide").exitReason()))
      if (mode === "hung") await new Promise(() => {})
      if (mode === "blocked") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
      await new Promise(resolve => setTimeout(resolve, 1000))
      await fs.promises.appendFile(done, "-end")
    }
  `)
  const host = spawn(process.execPath, [
    ...sessionEdit ? ["--require", preload] : [],
    "--import", "tsx", resolve("src/kamin-host/kamin-host.ts"),
    `--builtin-dir=${join(root, "builtin")}`, `--data-dir=${root}`,
  ], {
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, KAMIN_HOST_TRANSPORT: "stdio" },
  })
  host.stderr.resume()
  const lines = createInterface({ input: host.stdout })
  const address = new Promise<string>(resolveAddress => {
    lines.on("line", line => {
      const event = JSON.parse(line) as { channel?: string; payload: { wsPort: number; wsToken: string } }
      if (event.channel === "kamin-host:ready")
        resolveAddress(`ws://127.0.0.1:${String(event.payload.wsPort)}/rpc?token=${event.payload.wsToken}`)
    })
  })
  const exited = once(host, "exit") as Promise<[number | null]>
  try {
    await until(ready)
    if (mode === "panel") {
      const socket = new WebSocket(await address)
      try {
        await once(socket, "open")
        socket.send(JSON.stringify({ kind: "req", id: 1, method: "kamin:webview:restore", params: [] }))
        await expect.poll(() => readFileSync(done, "utf8")).toBe("begin-end")
      } finally { socket.terminate() }
    }
    const start = performance.now()
    if (leaving) host.stdin.write(`${JSON.stringify({ kind: "evt", channel: EVT_LEAVING, payload: leaving })}\n`)
    host.stdin.end()
    const [code] = await Promise.race([exited, wait(SHELL_MS, null, { ref: false }).then(() => [null])])
    const duration = performance.now() - start
    console.info("Host exit", mode, duration, "ms")
    // An extension that never returned to its event loop cannot have
    // confirmed its final storage. The shell must report this on restart.
    expect(code).toBe(mode === "blocked" || mode === "persistent" ? 1 : 0)
    if (sessionEdit) {
      const saved = { name: "last", pinned: true }
      expect(JSON.parse(readFileSync(before ? ready : done, "utf8"))).toMatchObject(saved)
      const writes = readFileSync(attempts, "utf8").length
      const [row] = (JSON.parse(readFileSync(sessions, "utf8")) as { sessions: unknown[] }).sessions
      if (mode === "persistent") {
        expect(writes).toBeGreaterThan(2)
        expect(writes).toBeLessThan(100)
        expect(row).toMatchObject({ name: "persisted" })
        expect(row).not.toHaveProperty("pinned")
      } else {
        if (mode === "pair") expect(writes).toBe(1)
        else expect(writes).toBeGreaterThanOrEqual(mode === "edge" ? 1 : 2)
        expect(row).toMatchObject(saved)
      }
    } else if (mode === "reason") expect(readFileSync(done, "utf8")).toBe(String(leaving))
    else if (mode !== "idle") expect(readFileSync(done, "utf8")).toBe(
      mode === "hung" || mode === "blocked" ? "begin" : "begin-end",
    )
    return duration
  } finally {
    if (host.exitCode === null) host.kill()
  }
}

it.each(["idle", "save", "restart", "panel", "late", "recover", "before", "persistent", "edge", "pair", "hung", "blocked"])("shuts down real processes (%s)", async mode => {
  expect(await exercise(mode)).toBeLessThan(SHELL_MS)
}, BOOT_MS + SHELL_MS)

it.each(["closed", "update", undefined])("tells an extension why the program ends (%s)", async leaving => {
  await exercise("reason", leaving)
}, BOOT_MS + SHELL_MS)
