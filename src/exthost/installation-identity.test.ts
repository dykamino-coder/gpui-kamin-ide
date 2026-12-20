import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Webviews } from "./api/webview.js"
import { installationIdentity } from "./installation-identity.js"
import * as identities from "./installation-identity.js"
import { makeLoader } from "./loader-fixture.js"
import { Registry } from "./registry.js"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe("installation identity for cached HTML", () => {
  it("does not traverse an installation during activation without a webview consumer", async () => {
    const root = mkdtempSync(join(tmpdir(), "kamin-lazy-identity-"))
    roots.push(root)
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "lazy", publisher: "audit",
      version: "1.0.0", main: "main.cjs", activationEvents: ["*"] }))
    writeFileSync(join(root, "main.cjs"), "exports.activate=()=>{}")
    const digest = vi.spyOn(identities, "installationIdentity")
    const webviews = new Webviews(() => true)
    const loader = makeLoader(new Registry(), webviews)
    loader.installRequireHook()
    try {
      expect((await loader.installFromDir(root)).activationError).toBeUndefined()
      expect(digest).not.toHaveBeenCalled()
    } finally { await loader.unloadAll(); webviews.dispose(); digest.mockRestore() }
  })
  it("publishes the installed content identity through the real loader", async () => {
    const root = mkdtempSync(join(tmpdir(), "kamin-html-identity-"))
    roots.push(root)
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "cached", publisher: "audit",
      version: "1.0.0", main: "main.cjs", activationEvents: ["*"] }))
    writeFileSync(join(root, "main.cjs"), "const v=require('vscode');exports.activate=()=>v.window.registerWebviewViewProvider('cached.view',{resolveWebviewView(view){view.webview.html='<p>cached</p>'}})")
    writeFileSync(join(root, "resource.txt"), "first resource")
    const publications: { channel: string; value: Record<string, unknown> }[] = []
    const webviews = new Webviews((channel, value) => { publications.push({ channel, value: value as Record<string, unknown> }); return true })
    const loader = makeLoader(new Registry(), webviews)
    loader.installRequireHook()
    const pages = () => publications.filter(p => p.channel === "kamin:webviewView:html")
    try {
      expect((await loader.installFromDir(root)).activationError).toBeUndefined()
      webviews.resolveView("cached.view")
      await expect.poll(() => pages().length).toBe(1)
      const first = pages().at(-1)?.value
      if (!first) throw new Error("first HTML publication missing")
      expect(first.installation).toBe(await installationIdentity(first.provider as string))
      await loader.setExtensionEnabled("audit.cached", false)
      // Resource changes invalidate cached HTML independently of module loading.
      writeFileSync(join(root, "resource.txt"), "second resource")
      expect((await loader.installFromDir(root)).activationError).toBeUndefined()
      webviews.resolveView("cached.view")
      await expect.poll(() => pages().length).toBe(2)
      const second = pages().at(-1)?.value
      if (!second) throw new Error("replacement HTML publication missing")
      expect(second.installation).toBe(await installationIdentity(second.provider as string))
      expect(second.installation).not.toBe(first.installation)
      expect(publications.filter(p => p.channel === "kamin:webviewView:identity").at(-1)?.value.installation).toBe(second.installation)
    } finally { await loader.unloadAll(); webviews.dispose() }
  })

  it("uses the native worker's canonical content digest", async () => {
    const root = mkdtempSync(join(tmpdir(), "kamin-identity-"))
    roots.push(root)
    mkdirSync(join(root, "node_modules", "shared"), { recursive: true })
    writeFileSync(join(root, "package.json"), "{}")
    writeFileSync(join(root, "node_modules", "shared", "index.js"), "version-one")
    expect(await installationIdentity(root)).toBe("68678915e29a7047a893105c47d6765d7470088c1a3c8ef5e75dd8eb90364e57")
  })
})
