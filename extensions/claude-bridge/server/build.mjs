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

const { metafile } = await build({
  absWorkingDir: server,
  // A thread starts from a file of its own, beside the server (regex-search.ts).
  entryPoints: { 'claude-bridge': 'bin/claude-bridge.ts', 'regex-worker': 'src/core/project-sessions/regex-worker.ts' },
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  packages: 'external',
  // For the packages too: in the image they lie outside this directory.
  tsconfig: path.join(server, 'tsconfig.json'),
  // Error stacks name the source files (node --enable-source-maps).
  sourcemap: true,
  metafile: true,
})
// A Bridge package is never installed, so one left as an import would stop the server at its start.
const left = Object.values(metafile.outputs).flatMap(({ imports }) =>
  imports.filter(({ external, path: name }) => external && name.startsWith('@kamin/')).map(({ path: name }) => name),
)
if (left.length)
  throw new Error(`Not built in: ${[...new Set(left)].join(', ')}. Add it to the paths of tsconfig.json.`)
console.log(`[server] built → ${outdir}`)
