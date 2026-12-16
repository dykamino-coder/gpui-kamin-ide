// Bundle the Claude Bridge extension host → builtin-extensions/claude-bridge/
// extension.js (CJS, the runtime artifact). The ported handlers import the
// explicit `@kaminide/host-compat` facade; `vscode` and ws's optional native
// addons stay external (resolved by the extension host / ws's own try/catch).
import esbuild from "esbuild"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const dir = path.dirname(fileURLToPath(import.meta.url))
const hostCompat = path.resolve(dir, "src/shim/host-compat.ts")
const outfile = path.resolve(dir, "../../../builtin-extensions/claude-bridge/extension.js")

// Shared Bridge packages (extensions/claude-bridge/packages) are imported by
// name from files of several applications: resolve the name to the one real
// file, whatever application the importing file belongs to. A contracts name
// resolves only through an entry that package exports.
const contracts = JSON.parse(fs.readFileSync(path.resolve(dir, "../packages/contracts/package.json"), "utf8")).exports
const bridgePackages = {
  name: "bridge-packages",
  setup(builder) {
    builder.onResolve({ filter: /^@kamin\/bridge-contracts\// }, (args) => {
      const entry = contracts["." + args.path.slice("@kamin/bridge-contracts".length)]
      if (!entry) return { errors: [{ text: `${args.path} is not an entry of @kamin/bridge-contracts` }] }
      return { path: path.resolve(dir, "../packages/contracts", entry) }
    })
    builder.onResolve({ filter: /^@kamin\/bridge-submissions\/navigation$/ }, () => ({
      path: path.resolve(dir, "../packages/submission-contract/navigation.ts"),
    }))
    const folders = { submissions: "submission-contract", elicitation: "elicitation-contract" }
    builder.onResolve({ filter: /^@kamin\/bridge-(submissions|elicitation)(?:\/fixtures)?$/ }, (args) => ({
      path: path.resolve(dir, "../packages", folders[args.path.split("/")[1].slice("bridge-".length)],
        args.path.endsWith("/fixtures") ? "fixtures.ts" : "index.ts"),
    }))
    builder.onResolve({ filter: /^@kamin\/bridge-client(?:\/host|\/node|\/(?:session|host)\/[^/]+)?$/ }, (args) => ({
      path: path.resolve(dir, "../packages/client", args.path === "@kamin/bridge-client" ? "index.ts" : args.path.slice("@kamin/bridge-client/".length) + ".ts"),
    }))
  },
}

await esbuild.build({
  // Keep module paths relative to this package, including shared node_modules.
  absWorkingDir: dir,
  preserveSymlinks: true,
  entryPoints: [path.resolve(dir, "src/index.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  outfile,
  external: ["vscode", "kaminide", "bufferutil", "utf-8-validate"],
  alias: { "@kaminide/host-compat": hostCompat },
  plugins: [bridgePackages],
  logLevel: "info",
})

console.log(`[claude-bridge] bundled → ${outfile}`)
