// A reinstall over the same path must run the new code: each load of an
// extension owns its module graph, CommonJS and ESM alike (audit H29).
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { makeLoader } from "./loader-fixture.js"
import type { ExtensionLoader } from "./loader.js"
import { Registry } from "./registry.js"

const roots: string[] = []
const loaders: ExtensionLoader[] = []
afterEach(async () => {
  for (const loader of loaders.splice(0)) await loader.unloadAll()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function extension(name: string, type: "commonjs" | "module"): string {
  const root = mkdtempSync(join(tmpdir(), `kamin-reinstall-${name}-`))
  roots.push(root)
  const esm = type === "module"
  writeFileSync(join(root, "package.json"), JSON.stringify({
    name, publisher: "audit", version: "1.0.0", main: esm ? "main.mjs" : "main.cjs", activationEvents: ["*"],
  }))
  writeFileSync(join(root, esm ? "main.mjs" : "main.cjs"), esm
    ? `import * as vscode from "vscode"
       import { version } from "./lib.mjs"
       export function activate(context) {
         context.subscriptions.push(vscode.commands.registerCommand("audit.${name}.version", () => version))
       }`
    : `const vscode = require("vscode")
       const { version } = require("./lib.cjs")
       exports.activate = (context) => {
         context.subscriptions.push(vscode.commands.registerCommand("audit.${name}.version", () => version))
       }`)
  return root
}

function writeLib(root: string, type: "commonjs" | "module", version: string): void {
  if (type === "module") writeFileSync(join(root, "lib.mjs"), `export const version = ${JSON.stringify(version)}`)
  else writeFileSync(join(root, "lib.cjs"), `exports.version = ${JSON.stringify(version)}`)
}

describe("reinstall over the same path", () => {
  // ESM goes through Node's own loader hooks, which vitest's module runner
  // bypasses: that case runs the real loader in a child Node below.
  for (const type of ["commonjs"] as const) {
    it(`runs the new ${type} code, not the cached old modules`, async () => {
      const name = "cjsfresh"
      const root = extension(name, type)
      writeLib(root, type, "A")
      const registry = new Registry()
      const loader = makeLoader(registry)
      loader.installRequireHook()
      loaders.push(loader)
      await loader.installFromDir(root)
      expect(await registry.executeCommand(`audit.${name}.version`)).toBe("A")
      writeLib(root, type, "B")
      await loader.installFromDir(root)
      expect(await registry.executeCommand(`audit.${name}.version`)).toBe("B")
    })
  }

  it("loads a re-enabled extension from its files, not from the previous load", async () => {
    const root = extension("toggled", "commonjs")
    writeLib(root, "commonjs", "A")
    const registry = new Registry()
    const loader = makeLoader(registry)
    loader.installRequireHook()
    loaders.push(loader)
    await loader.installFromDir(root)
    await loader.setExtensionEnabled("audit.toggled", false)
    writeLib(root, "commonjs", "B")
    await loader.setExtensionEnabled("audit.toggled", true)
    expect(await registry.executeCommand("audit.toggled.version")).toBe("B")
  })
})

it("runs the new ESM code after a reinstall over the same path, in real Node", () => {
  const root = extension("esmfresh", "module")
  writeLib(root, "module", "A")
  const script = `
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const { makeLoader } = require('./src/exthost/loader-fixture.ts');
    const { Registry } = require('./src/exthost/registry.ts');
    const root = ${JSON.stringify(root)};
    const registry = new Registry();
    const loader = makeLoader(registry);
    try {
      loader.installRequireHook();
      const first = await loader.installFromDir(root);
      assert.equal(first.activationError, undefined, first.activationError);
      assert.equal(await registry.executeCommand('audit.esmfresh.version'), 'A');
      writeFileSync(join(root, 'lib.mjs'), 'export const version = "B"');
      await loader.installFromDir(root);
      assert.equal(await registry.executeCommand('audit.esmfresh.version'), 'B');
    } finally { await loader.unloadAll() }
  `
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], { cwd: process.cwd(), encoding: "utf8" })
  expect(result.status, result.stderr || result.stdout).toBe(0)
})