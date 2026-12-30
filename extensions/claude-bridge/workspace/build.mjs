import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readFile } from 'node:fs/promises'

// The shared Bridge packages (extensions/claude-bridge/packages) are source,
// not runtime dependencies: bundle them (by name, from files of any
// application) instead of leaving them to `packages: 'external'`. A contracts
// name resolves only through an entry that package exports.
const contracts = JSON.parse(fs.readFileSync('../packages/contracts/package.json', 'utf8')).exports
const host = JSON.parse(fs.readFileSync('../packages/host/package.json', 'utf8')).exports
const browserClient = JSON.parse(fs.readFileSync('../packages/browser-client/package.json', 'utf8')).exports
const bridgePackages = {
  name: 'bridge-packages',
  setup(builder) {
    builder.onResolve({ filter: /^@kamin\/bridge-contracts\// }, (args) => {
      const entry = contracts['.' + args.path.slice('@kamin/bridge-contracts'.length)]
      if (!entry) return { errors: [{ text: `${args.path} is not an entry of @kamin/bridge-contracts` }] }
      return { path: path.resolve('../packages/contracts', entry) }
    })
    builder.onResolve({ filter: /^@kamin\/bridge-host\// }, (args) => {
      const entry = host['.' + args.path.slice('@kamin/bridge-host'.length)]
      if (!entry) return { errors: [{ text: `${args.path} is not an entry of @kamin/bridge-host` }] }
      return { path: path.resolve('../packages/host', entry) }
    })
    builder.onResolve({ filter: /^@kamin\/bridge-browser-client\// }, (args) => {
      const entry = browserClient['.' + args.path.slice('@kamin/bridge-browser-client'.length)]
      if (!entry) return { errors: [{ text: `${args.path} is not an entry of @kamin/bridge-browser-client` }] }
      return { path: path.resolve('../packages/browser-client', entry) }
    })
    builder.onResolve({ filter: /^@kamin\/bridge-submissions\/navigation$/ }, () => ({
      path: path.resolve("../packages/submission-contract/navigation.ts"),
    }))
    const folders = { submissions: 'submission-contract', elicitation: 'elicitation-contract' }
    builder.onResolve({ filter: /^@kamin\/bridge-(submissions|elicitation)(?:\/fixtures)?$/ }, args => ({
      path: path.resolve('../packages', folders[args.path.split('/')[1].slice('bridge-'.length)],
        args.path.endsWith('/fixtures') ? 'fixtures.ts' : 'index.ts'),
    }))
    // Any module of the client package, as tsconfig paths map it ('@kamin/bridge-client/*').
    builder.onResolve({ filter: /^@kamin\/bridge-client(?:\/.+)?$/ }, args => ({
      path: path.resolve('../packages/client', args.path === '@kamin/bridge-client' ? 'index.ts' : args.path.slice('@kamin/bridge-client/'.length) + '.ts'),
    }))
    // No Bridge package is ever a run-time dependency: one this plugin does not
    // map fails the build instead of leaving a require that only resolves
    // where some tsconfig or node_modules happens to supply it.
    builder.onResolve({ filter: /^@kamin\// }, args => ({
      errors: [{ text: `${args.path} is not a bundled Bridge package entry` }],
    }))
  },
}

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  plugins: [bridgePackages],
})

// cli.cjs requires ./headless.cjs instead of bundling a second copy: the
// container executable and @kaminide/bridge-workspace-host run one composition.
const sharedComposition = {
  name: 'shared-composition',
  setup(builder) {
    builder.onResolve({ filter: /^\.\/headless\.js$/ }, args =>
      path.basename(args.importer) === 'cli.ts' ? { path: './headless.cjs', external: true } : undefined)
  },
}

// Use the SAME BridgeHost and handler graph as the VSIX. Only the VS Code API
// boundary is replaced; the host-compat IPC facade itself remains shared.
const result = await build({
  entryPoints: { runtime: 'src/runtime.ts', headless: 'src/headless.ts', cli: 'src/cli.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  define: { BRIDGE_VERSION: JSON.stringify(JSON.parse(await readFile('../../../builtin-extensions/claude-bridge/package.json', 'utf8')).version) },
  packages: 'external',
  alias: {
    vscode: path.resolve('src/environment.ts'),
    '@kaminide/host-compat': path.resolve('../packages/host/shim/host-compat.ts'),
  },
  plugins: [sharedComposition, bridgePackages],
  logOverride: { 'import-is-undefined': 'error' },
  minifySyntax: true,
  charset: 'utf8',
  metafile: true,
})

// Packages the host bundle loads at run time; pack-headless.mjs declares them.
const headless = Object.entries(result.metafile.outputs).find(([file]) => file.endsWith('headless.cjs'))[1]
fs.writeFileSync('dist/headless.imports.json', JSON.stringify(['@resvg/resvg-wasm', ...new Set(headless.imports
  .filter(entry => entry.external).map(entry => entry.path))].sort(), null, 2) + '\n')
// Bytes each source module adds to the host bundle, for the release size budget
// (scripts/release/library-budget.mjs names the module that grew).
fs.writeFileSync('dist/headless.modules.json', JSON.stringify(Object.fromEntries(Object.entries(headless.inputs)
  .map(([file, input]) => [file, input.bytesInOutput]).filter(([, bytes]) => bytes > 0).sort()), null, 1) + '\n')

// Public declarations come from src/headless.ts itself, never a hand-written copy.
if (!process.argv.includes('--no-types')) {
  execFileSync(process.execPath, [path.resolve('node_modules/dts-bundle-generator/dist/bin/dts-bundle-generator.js'),
    '--silent', '--no-banner', '--project', 'tsconfig.runtime.json', '--export-referenced-types', 'false',
    '-o', 'dist/headless.d.ts', 'src/headless.ts'], { stdio: 'inherit' })
}
