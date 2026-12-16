// Resolve shared Bridge package names from every application's source files.
import path from "node:path"

export function bridgePackageAliases(dir) {
  // Native resolution retains package.json's module type for every subpath.
  // Absolute onResolve results bypass that lookup and can race relative imports.
  return {
    "@kamin/bridge-client": path.resolve(dir, "../packages/client"),
    "@kamin/bridge-submissions": path.resolve(dir, "../packages/submission-contract"),
    "@kamin/bridge-elicitation": path.resolve(dir, "../packages/elicitation-contract"),
  }
}
