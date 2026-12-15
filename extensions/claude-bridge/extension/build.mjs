// Bundle the Claude Bridge extension host → builtin-extensions/claude-bridge/
// extension.js (CJS, the runtime artifact). The ported handlers import the
// explicit `@kaminide/host-compat` facade; `vscode` and ws's optional native
// addons stay external (resolved by the extension host / ws's own try/catch).
import esbuild from "esbuild"
import path from "node:path"
import { fileURLToPath } from "node:url"

const dir = path.dirname(fileURLToPath(import.meta.url))
const hostCompat = path.resolve(dir, "src/shim/host-compat.ts")
const outfile = path.resolve(dir, "../../../builtin-extensions/claude-bridge/extension.js")

// Shared Bridge packages (extensions/claude-bridge/packages) are linked into
// several node_modules folders; with preserveSymlinks each link would bundle its
// own copy. Resolve them through their exports to the one real file instead.
const bridgePackages = {
  name: "bridge-packages",
  setup(builder) {
    builder.onResolve({ filter: /^@kamin\/bridge-submissions(?:\/.*)?$/ }, (args) =>
      ({ path: fileURLToPath(import.meta.resolve(args.path)) }))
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
