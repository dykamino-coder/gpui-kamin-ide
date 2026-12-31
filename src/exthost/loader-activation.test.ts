// The real loader against sideloaded extensions in a temp dir: what an
// activation leaves behind when it fails, or when its extension is disabled
// while it still runs, and how long a disable waits for `deactivate`.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { makeLoader } from "./loader-fixture.js"
import type { ExtensionLoader } from "./loader.js"
import { Registry } from "./registry.js"

interface Probe {
  started?: boolean
  gate?: Promise<void>
  deactivated: number
  deactivateGate?: Promise<void>
}
const probe = (): Probe => (globalThis as unknown as { __kaminAuditProbe: Probe }).__kaminAuditProbe

const roots: string[] = []
const loaders: ExtensionLoader[] = []
afterEach(async () => {
  for (const loader of loaders.splice(0)) await loader.unloadAll()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  delete (globalThis as { __kaminAuditProbe?: Probe }).__kaminAuditProbe
})

function extension(name: string, main: string): string {
  const root = mkdtempSync(join(tmpdir(), `kamin-activation-${name}-`))
  roots.push(root)
  writeFileSync(join(root, "package.json"), JSON.stringify({
    name, publisher: "audit", version: "1.0.0", main: "main.cjs", activationEvents: ["*"],
  }))
  writeFileSync(join(root, "main.cjs"), main)
  ;(globalThis as unknown as { __kaminAuditProbe: Probe }).__kaminAuditProbe = { deactivated: 0 }
  return root
}

function loaderWith(registry: Registry, deactivateTimeoutMs?: number): ExtensionLoader {
  const loader = makeLoader(registry, undefined, deactivateTimeoutMs)
  loader.installRequireHook()
  loaders.push(loader)
  return loader
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

describe("extension activation lifetime", () => {
  it("keeps each loader's storage and logs private until unload", async () => {
    const root = extension("paths", `
      const vscode = require("vscode")
      exports.activate = (context) => {
        const dirs = [context.globalStorageUri.fsPath, context.logUri.fsPath]
        context.subscriptions.push(vscode.commands.registerCommand("audit.paths.dirs", () => dirs))
      }`)
    const registry = new Registry()
    const loader = loaderWith(registry)
    await loader.installFromDir(root)
    const [storage, log] = await registry.executeCommand("audit.paths.dirs") as [string, string]
    const home = dirname(storage)
    expect(dirname(log)).toBe(home)
    expect(relative(tmpdir(), dirname(home))).toBe("")
    expect(existsSync(home)).toBe(true)
    await loader.unloadAll()
    expect(existsSync(home)).toBe(false)
  })

  it("removes what a failed activate registered, so the extension can be enabled again", async () => {
    const root = extension("broken", `
      const vscode = require("vscode")
      exports.activate = (context) => {
        context.subscriptions.push(vscode.commands.registerCommand("audit.broken.kept", () => 1))
        vscode.commands.registerCommand("audit.broken.loose", () => 2)
        throw new Error("no JDK")
      }`)
    const registry = new Registry()
    const loader = loaderWith(registry)
    const descriptor = await loader.installFromDir(root)
    expect(descriptor.activationError).toMatch(/no JDK/)
    expect(registry.hasCommand("audit.broken.kept")).toBe(false)
    expect(registry.hasCommand("audit.broken.loose")).toBe(false)
    await loader.setExtensionEnabled("audit.broken", false)
    await loader.setExtensionEnabled("audit.broken", true)
    expect(loader.list().find((d) => d.id === "audit.broken")?.activationError).toMatch(/no JDK/)
  })

  it("releases what an activation registered when the extension is disabled before it finishes", async () => {
    const root = extension("slow", `
      const vscode = require("vscode")
      const probe = globalThis.__kaminAuditProbe
      exports.activate = async (context) => {
        context.subscriptions.push(vscode.commands.registerCommand("audit.slow.early", () => 1))
        probe.started = true
        await probe.gate
        context.subscriptions.push(vscode.commands.registerCommand("audit.slow.late", () => 2))
      }
      exports.deactivate = () => { probe.deactivated++ }`)
    const release = gate()
    probe().gate = release.promise
    const registry = new Registry()
    const loader = loaderWith(registry)
    const install = loader.installFromDir(root)
    await expect.poll(() => probe().started).toBe(true)
    const disabled = loader.setExtensionEnabled("audit.slow", false)
    release.open()
    await disabled
    // Disabled mid-install: the install has no extension left to describe.
    await install.catch(() => undefined)
    await expect.poll(() => probe().deactivated).toBe(1)
    expect(registry.hasCommand("audit.slow.early")).toBe(false)
    expect(registry.hasCommand("audit.slow.late")).toBe(false)
  })

  it("waits for an asynchronous deactivate before it removes the extension's commands", async () => {
    const root = extension("tidy", `
      const vscode = require("vscode")
      const probe = globalThis.__kaminAuditProbe
      exports.activate = (context) => {
        context.subscriptions.push(vscode.commands.registerCommand("audit.tidy.flush", () => 1))
      }
      exports.deactivate = async () => { await probe.deactivateGate; probe.deactivated++ }`)
    const flush = gate()
    probe().deactivateGate = flush.promise
    const registry = new Registry()
    const loader = loaderWith(registry)
    await loader.installFromDir(root)
    let settled = false
    const disabled = loader.setExtensionEnabled("audit.tidy", false).then(() => { settled = true })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(settled).toBe(false)
    expect(registry.hasCommand("audit.tidy.flush")).toBe(true)
    flush.open()
    await disabled
    expect(probe().deactivated).toBe(1)
    expect(registry.hasCommand("audit.tidy.flush")).toBe(false)
  })

  it("stops waiting for a deactivate that never settles once the deadline passes", async () => {
    const root = extension("stuck", `
      exports.activate = () => {}
      exports.deactivate = () => new Promise(() => {})`)
    const loader = loaderWith(new Registry(), 50)
    await loader.installFromDir(root)
    const started = Date.now()
    await loader.setExtensionEnabled("audit.stuck", false)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})
