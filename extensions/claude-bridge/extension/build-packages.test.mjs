import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import esbuild from "esbuild"
import { expect, test } from "vitest"
import { bridgeContractEntries, bridgeHostDependencies, bridgePackageAliases } from "./build-packages.mjs"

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
      alias: bridgePackageAliases(dir),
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
      alias: bridgePackageAliases(dir),
      plugins: [bridgeContractEntries(dir)],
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
test("the host package's npm imports bundle this application's installed copy", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bridge-package-build-"))
  try {
    const dir = path.join(root, "extension")
    const host = path.join(root, "packages/host")
    const install = async (base, label) => {
      await mkdir(path.join(base, "node_modules/dep"), { recursive: true })
      await writeFile(path.join(base, "node_modules/dep/package.json"), '{"name":"dep","main":"index.js"}')
      await writeFile(path.join(base, "node_modules/dep/index.js"), `module.exports = "${label}"`)
    }
    await install(dir, "application copy")
    // A copy nearer to the moved file, as a repository root install would be.
    await install(root, "other copy")
    await mkdir(host, { recursive: true })
    await writeFile(path.join(host, "package.json"), JSON.stringify({
      type: "module", peerDependencies: { dep: "^1", environment: "^1", vitest: "^5" }, peerDependenciesMeta: { vitest: { optional: true } },
    }))
    await writeFile(path.join(host, "use.ts"), "import dep from 'dep'; export const used = dep;")
    // The runner provides vitest and "environment" is not installed: neither is aliased.
    expect(Object.keys(bridgeHostDependencies(dir))).toEqual(["dep"])
    const result = await esbuild.build({
      absWorkingDir: dir,
      stdin: { contents: "export { used } from '@kamin/bridge-host/use'", resolveDir: dir },
      bundle: true,
      platform: "node",
      format: "cjs",
      alias: { ...bridgePackageAliases(dir), ...bridgeHostDependencies(dir) },
      write: false,
      logLevel: "silent",
    })
    expect(result.outputFiles[0].text).toContain("application copy")
    expect(result.outputFiles[0].text).not.toContain("other copy")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})