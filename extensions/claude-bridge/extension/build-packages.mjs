// Resolve shared Bridge package names from every application's source files.
import fs from "node:fs"
import path from "node:path"

export function bridgeClientAlias(dir) {
  // Native aliases retain package.json's module type for every subpath.
  return {
    "@kamin/bridge-client": path.resolve(dir, "../packages/client"),
    "@kamin/bridge-contracts": path.resolve(dir, "../packages/contracts"),
  }
}

export function bridgePackages(dir) {
  // A contracts name resolves only through an entry that package exports; a
  // listed one goes on to the native alias above.
  const manifest = path.resolve(dir, "../packages/contracts/package.json")
  const contracts = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")).exports : {}
  return {
    name: "bridge-packages",
    setup(builder) {
      builder.onResolve({ filter: /^@kamin\/bridge-contracts\// }, (args) =>
        contracts["." + args.path.slice("@kamin/bridge-contracts".length)]
          ? undefined
          : { errors: [{ text: `${args.path} is not an entry of @kamin/bridge-contracts` }] })
      builder.onResolve({ filter: /^@kamin\/bridge-submissions\/navigation$/ }, () => ({
        path: path.resolve(dir, "../packages/submission-contract/navigation.ts"),
      }))
      const folders = { submissions: "submission-contract", elicitation: "elicitation-contract" }
      builder.onResolve({ filter: /^@kamin\/bridge-(submissions|elicitation)(?:\/fixtures)?$/ }, (args) => ({
        path: path.resolve(dir, "../packages", folders[args.path.split("/")[1].slice("bridge-".length)],
          args.path.endsWith("/fixtures") ? "fixtures.ts" : "index.ts"),
      }))
    },
  }
}