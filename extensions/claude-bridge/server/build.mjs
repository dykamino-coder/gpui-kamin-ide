// node build.mjs [output directory] — the server as one JavaScript file for the image.
//
// The image starts it with plain node: compiling some 700 modules at every
// start took seconds and a second node process. A checkout still runs the
// sources (npm start). The Bridge packages (@kamin/*, tsconfig.json paths) are
// built in; the npm dependencies stay in node_modules, native modules included.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const server = path.dirname(fileURLToPath(import.meta.url))
const outdir = path.resolve(process.argv[2] ?? path.join(server, 'dist/server'))

await build({
  absWorkingDir: server,
  entryPoints: ['bin/claude-bridge.ts'],
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  packages: 'external',
  // Error stacks name the source files (node --enable-source-maps).
  sourcemap: true,
})
console.log(`[server] built → ${outdir}`)
