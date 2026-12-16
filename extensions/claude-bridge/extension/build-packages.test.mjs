import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import esbuild from "esbuild"
import { expect, test } from "vitest"
import { bridgeClientAlias, bridgePackages } from "./build-packages.mjs"

test("client aliases preserve the package's Node ESM default-import semantics", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bridge-package-build-"))
  try {
    const dir = path.join(root, "extension")
    const client = path.join(root, "packages/client")
    await mkdir(dir, { recursive: true })
    await mkdir(path.join(client, "host"), { recursive: true })
    await writeFile(path.join(client, "package.json"), '{"type":"module"}')
    await writeFile(path.join(client, "host/transcript-file.ts"),
      "import value from 'legacy-dependency'; export const selected = value;")
    const result = await esbuild.build({
      absWorkingDir: dir,
      stdin: { contents: "export { selected } from '@kamin/bridge-client/host/transcript-file'", resolveDir: dir },
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["legacy-dependency"],
      alias: bridgeClientAlias(dir),
      plugins: [bridgePackages(dir)],
      write: false,
    })
    const legacy = { __esModule: true, default: "transpiler default", value: "Node default" }
    const module = { exports: {} }
    new Function("require", "module", result.outputFiles[0].text)(() => legacy, module)
    expect(module.exports.selected).toBe(legacy)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a contracts name resolves only through an entry the package exports", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bridge-package-build-"))
  try {
    const dir = path.join(root, "extension")
    const contracts = path.join(root, "packages/contracts")
    await mkdir(dir, { recursive: true })
    await mkdir(contracts, { recursive: true })
    await writeFile(path.join(contracts, "package.json"), '{"type":"module","exports":{"./listed":"./listed.ts"}}')
    await writeFile(path.join(contracts, "listed.ts"), "export const listed = 1")
    await writeFile(path.join(contracts, "inner.ts"), "export const inner = 1")
    const bundle = (contents) => esbuild.build({
      absWorkingDir: dir,
      stdin: { contents, resolveDir: dir },
      bundle: true,
      platform: "node",
      format: "cjs",
      alias: bridgeClientAlias(dir),
      plugins: [bridgePackages(dir)],
      write: false,
      logLevel: "silent",
    })
    const listed = await bundle("export { listed } from '@kamin/bridge-contracts/listed'")
    expect(listed.outputFiles[0].text).toContain("listed = 1")
    await expect(bundle("export { inner } from '@kamin/bridge-contracts/inner'"))
      .rejects.toThrow("@kamin/bridge-contracts/inner is not an entry of @kamin/bridge-contracts")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})