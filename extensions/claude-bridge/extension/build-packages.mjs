// Resolve shared Bridge package names from every application's source files.
import path from "node:path"

export function bridgeClientAlias(dir) {
  // Native aliases retain package.json's module type for every subpath.
  return { "@kamin/bridge-client": path.resolve(dir, "../packages/client") }
}

export function bridgePackages(dir) {
  return {
    name: "bridge-packages",
    setup(builder) {
      const folders = { submissions: "submission-contract", elicitation: "elicitation-contract" }
      builder.onResolve({ filter: /^@kamin\/bridge-(submissions|elicitation)(?:\/fixtures)?$/ }, (args) => ({
        path: path.resolve(dir, "../packages", folders[args.path.split("/")[1].slice("bridge-".length)],
          args.path.endsWith("/fixtures") ? "fixtures.ts" : "index.ts"),
      }))
    },
  }
}
