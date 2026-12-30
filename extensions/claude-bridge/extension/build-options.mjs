// Bundle the extension host for the native GPUI shell.
import path from "node:path"
import { fileURLToPath } from "node:url"
import { bridgeContractEntries, bridgeHostDependencies, bridgePackageAliases } from "./build-packages.mjs"

const dir = path.dirname(fileURLToPath(import.meta.url))
const hostCompat = path.resolve(dir, "../packages/host/shim/host-compat.ts")
const outfile = path.resolve(dir, "../../../builtin-extensions/claude-bridge/extension.js")

export const extensionBuildOptions = {
  absWorkingDir: dir,
  preserveSymlinks: true,
  entryPoints: [path.resolve(dir, "src/index.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  outfile,
  external: ["vscode", "kaminide", "bufferutil", "utf-8-validate"],
  // Let the native resolver retain package.json/tsconfig metadata. Returning a
  // bare path from onResolve loses it and makes interop depend on which import
  // route reaches the shared module first. Directory aliases also cover subpaths.
  alias: {
    "@kaminide/host-compat": hostCompat,
    ...bridgePackageAliases(dir),
    ...bridgeHostDependencies(dir),
  },
  // A contracts name not listed in that package's exports fails the build.
  plugins: [bridgeContractEntries(dir)],
  logLevel: "info",
}
