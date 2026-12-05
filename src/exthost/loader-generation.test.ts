import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { Webviews } from "./api/webview.js"
import { makeLoader } from "./loader-fixture.js"
import { Registry } from "./registry.js"
import { installationIdentity } from "./installation-identity.js"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function installation(name: string, esm: boolean, revision = 1): string {
  const root = mkdtempSync(join(tmpdir(), "kamin-generation-"))
  roots.push(root)
  writeFileSync(join(root, "package.json"), JSON.stringify({ name, publisher: "audit", version: "1.0.0",
    main: esm ? "main.mjs" : "main.cjs", activationEvents: ["*"], type: esm ? "module" : "commonjs" }))
  const library = join(root, "node_modules", "shared-library")
  mkdirSync(library, { recursive: true })
  writeFileSync(join(library, "package.json"), JSON.stringify({ name: "shared-library", main: "index.js", type: esm ? "module" : "commonjs" }))
  writeFileSync(join(library, "index.js"), esm
    ? `import vscode from 'vscode'; export function open(){return vscode.window.createWebviewPanel('preview','${name}-${revision}',1,{})}`
    : `const vscode=require('node:module').createRequire(__filename)('vscode'); exports.open=()=>vscode.window.createWebviewPanel('preview','${name}-${revision}',1,{})`)
  writeFileSync(join(root, esm ? "main.mjs" : "main.cjs"), esm
    ? `import vscode from 'vscode'; import {open} from 'shared-library'; export function activate(){vscode.commands.registerCommand('${name}.open',open); open()}`
    : `const vscode=require('vscode');const {open}=require('shared-library'); exports.activate=()=>{vscode.commands.registerCommand('${name}.open',open);open()}`)
  return root
}

describe("installation graph ownership through the real loader", () => {
  it("publishes the installed content identity with each resolved HTML revision", async () => {
    const registry = new Registry()
    const publications: { channel: string; value: Record<string, unknown> }[] = []
    const webviews = new Webviews((channel, value) => { publications.push({ channel, value: value as Record<string, unknown> }); return true })
    const loader = makeLoader(registry, webviews)
    const source = installation("cached", false)
    writeFileSync(join(source, "main.cjs"), "const v=require('vscode');const {open}=require('shared-library');exports.activate=()=>v.window.registerWebviewViewProvider('cached.view',{resolveWebviewView(view){view.webview.html='<p>'+open().title+'</p>'}})")
    const pages = () => publications.filter(p => p.channel === "kamin:webviewView:html")
    try {
      expect((await loader.installFromDir(source)).activationError).toBeUndefined()
      webviews.resolveView("cached.view")
      const first = pages().at(-1)!.value
      expect(first.installation).toBe(installationIdentity(first.provider as string))
      expect(first.html).toContain("cached-1")
      await loader.setExtensionEnabled("audit.cached", false)
      writeFileSync(join(source, "node_modules", "shared-library", "index.js"), "const v=require('vscode');exports.open=()=>v.window.createWebviewPanel('preview','cached-2',1,{})")
      expect((await loader.installFromDir(source)).activationError).toBeUndefined()
      webviews.resolveView("cached.view")
      const second = pages().at(-1)!.value
      expect(second.html).toContain("cached-2")
      expect(second.installation).toBe(installationIdentity(second.provider as string))
      expect(second.installation).not.toBe(first.installation)
      const identity = publications.filter(p => p.channel === "kamin:webviewView:identity").at(-1)!.value
      expect(identity.installation).toBe(second.installation)
    } finally { loader.unloadAll(); webviews.dispose() }
  })

  it("uses the native worker's canonical content digest", () => {
    const root = mkdtempSync(join(tmpdir(), "kamin-identity-"))
    roots.push(root)
    mkdirSync(join(root, "node_modules", "shared"), { recursive: true })
    writeFileSync(join(root, "package.json"), "{}")
    writeFileSync(join(root, "node_modules", "shared", "index.js"), "version-one")
    expect(installationIdentity(root)).toBe("68678915e29a7047a893105c47d6765d7470088c1a3c8ef5e75dd8eb90364e57")
  })

  it.each([false, true])("isolates nested dependencies, replacement and revocation (esm=%s)", async esm => {
    const registry = new Registry()
    const publications: { channel: string; value: Record<string, unknown> }[] = []
    const webviews = new Webviews((channel, value) => { publications.push({ channel, value: value as Record<string, unknown> }); return true })
    const loader = makeLoader(registry, webviews)
    const a = installation("a", esm)
    const b = installation("b", esm)
    try {
      expect((await loader.installFromDir(a)).activationError).toBeUndefined()
      expect((await loader.installFromDir(b)).activationError).toBeUndefined()
      const creates = () => publications.filter(p => p.channel === "kamin:webview:create")
      expect(creates().map(p => p.value.ownerExtId)).toEqual(["audit.a", "audit.b"])
      await loader.setExtensionEnabled("audit.a", false)
      expect(registry.hasCommand("a.open")).toBe(false)
      expect(registry.hasCommand("b.open")).toBe(true)
      await registry.executeCommand("b.open")
      expect(creates().at(-1)?.value.ownerExtId).toBe("audit.b")
      const dependency = join(a, "node_modules", "shared-library", "index.js")
      writeFileSync(dependency, esm
        ? "import vscode from 'vscode'; export function open(){return vscode.window.createWebviewPanel('preview','a-2',1,{})}"
        : "const vscode=require('vscode');exports.open=()=>vscode.window.createWebviewPanel('preview','a-2',1,{})")
      expect((await loader.installFromDir(a)).activationError).toBeUndefined()
      expect(creates().at(-1)?.value.title).toBe("a-2")
    } finally { loader.unloadAll(); webviews.dispose() }
  })

  it("revokes registrations made before an activation failure", async () => {
    const registry = new Registry()
    const loader = makeLoader(registry)
    const root = installation("failure", false)
    writeFileSync(join(root, "main.cjs"), "const v=require('vscode');exports.activate=()=>{v.commands.registerCommand('failure.leak',()=>1);throw Error('activation rejected')}")
    try {
      const result = await loader.installFromDir(root)
      expect(result.active).toBe(false)
      expect(result.activationError).toContain("activation rejected")
      expect(registry.hasCommand("failure.leak")).toBe(false)
    } finally { loader.unloadAll() }
  })
})
