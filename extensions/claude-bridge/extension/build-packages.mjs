// Resolve shared Bridge package names from every application's source files.
import fs from "node:fs"
import path from "node:path"

export function bridgePackageAliases(dir) {
  // Native resolution retains package.json's module type for every subpath.
  // Absolute onResolve results bypass that lookup and can race relative imports.
  return {
    "@kamin/bridge-client": path.resolve(dir, "../packages/client"),
    "@kamin/bridge-contracts": path.resolve(dir, "../packages/contracts"),
    "@kamin/bridge-host": path.resolve(dir, "../packages/host"),
    "@kamin/bridge-submissions": path.resolve(dir, "../packages/submission-contract"),
    "@kamin/bridge-elicitation": path.resolve(dir, "../packages/elicitation-contract"),
  }
}

/** The host package is source only: its npm imports resolve from this
 *  application's own dependencies, as the files did before they moved there. */
export function bridgeHostDependencies(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(dir, "../packages/host/package.json"), "utf8"))
  // An optional peer (vitest) serves only the tests there, and a peer this
  // application does not install (vscode) is its host environment: the runner
  // and the build's externals provide those.
  const optional = (name) => manifest.peerDependenciesMeta?.[name]?.optional === true
  return Object.fromEntries(Object.keys(manifest.peerDependencies ?? {})
    .filter((name) => !optional(name) && fs.existsSync(path.resolve(dir, "node_modules", name, "package.json")))
    .map((name) => [name, path.resolve(dir, "node_modules", name)]))
}

/** A contracts name resolves only through an entry that package exports: an
 *  unlisted one fails the build, a listed one goes on to the native alias. */
export function bridgeContractEntries(dir) {
  const manifest = path.resolve(dir, "../packages/contracts/package.json")
  const contracts = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")).exports : {}
  return {
    name: "bridge-contract-entries",
    setup(builder) {
      builder.onResolve({ filter: /^@kamin\/bridge-contracts\// }, (args) =>
        contracts["." + args.path.slice("@kamin/bridge-contracts".length)]
          ? undefined
          : { errors: [{ text: `${args.path} is not an entry of @kamin/bridge-contracts` }] })
    },
  }
}