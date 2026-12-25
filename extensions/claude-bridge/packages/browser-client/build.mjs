// ESM bundles and declaration bundles of @kaminide/bridge-browser-client.
// Declarations are generated from src/, never written by hand.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const here = import.meta.dirname
const result = await build({
  absWorkingDir: here,
  entryPoints: { index: 'src/index.ts', preview: 'src/preview.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  // Keep ESM exports, property names and line breaks. Shorten local bindings
  // without shipping the bundled sources in a map.
  minifyIdentifiers: true,
  sourcemap: false,
  logLevel: 'warning',
  minifySyntax: true,
  charset: 'utf8',
  metafile: true,
})
// Bytes each source module adds to each bundle, for the release size budget
// (scripts/release/library-budget.mjs names the module that grew).
const modules = {}
for (const [file, output] of Object.entries(result.metafile.outputs)) {
  for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
    if (bytesInOutput > 0) modules[`${path.basename(file)}: ${input}`] = bytesInOutput
  }
}
fs.writeFileSync(path.join(here, 'dist/modules.json'), JSON.stringify(Object.fromEntries(Object.entries(modules).sort()), null, 1) + '\n')
for (const entry of ['index', 'preview']) {
  execFileSync(process.execPath, [path.join(here, 'node_modules/dts-bundle-generator/dist/bin/dts-bundle-generator.js'),
    '--silent', '--no-banner', '--project', 'tsconfig.json', '--export-referenced-types', 'false', '-o', `dist/${entry}.d.ts`, `src/${entry}.ts`],
  { cwd: here, stdio: 'inherit' })
}
