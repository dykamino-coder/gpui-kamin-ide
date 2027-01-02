// The library and its examples run in any JavaScript runtime: they bundle for
// the browser platform (no Node built-in imported anywhere) and type-check with
// neither Node nor DOM types (no runtime global beyond runtime.d.ts).
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packages = path.resolve(root, '..')
// The runner of this suite (the extension) provides the tools; the package has
// no dependencies of its own.
const runner = createRequire(path.join(packages, '..', 'extension', 'package.json'))
const { build } = runner('esbuild') as typeof import('esbuild')
const ts = runner('typescript') as typeof import('typescript')

it('bundles the entry and both examples for the browser without a Node built-in', async () => {
  const result = await build({
    entryPoints: ['index.ts', 'examples/browser.ts', 'examples/headless.ts'].map((file) => path.join(root, file)),
    bundle: true,
    write: false,
    outdir: 'out',
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
    metafile: true,
    plugins: [
      {
        name: 'bridge-packages',
        setup(builder) {
          builder.onResolve({ filter: /^@kamin\/bridge-client$/ }, () => ({ path: path.join(root, 'index.ts') }))
          builder.onResolve({ filter: /^@kamin\/bridge-submissions$/ }, () => ({
            path: path.join(packages, 'submission-contract', 'index.ts'),
          }))
        },
      },
    ],
  })
  expect(result.errors).toEqual([])
  const inputs = Object.keys(result.metafile!.inputs)
  // Only the two packages: nothing of an app, nothing from node_modules.
  expect(inputs.filter((file) => !/(^|\/)packages\/(client|submission-contract)\//.test(file))).toEqual([])
  const entry = result.outputFiles.find((file) => file.path.endsWith(`${path.sep}index.js`))!
  // Unminified, comments kept: the session, its replies and waits (API 4), the
  // submission contract it checks every sent and received submission frame with
  // (about 8 kB of it), and the message assembler with the transcript order rules
  // it joins a several-record answer by (about 10 kB, API 7), and the rule that
  // stops starting an engine that ends at its start (about 2 kB). The rule that tells
  // Claude's notes from its reasoning is about 1 kB.
  // Receipt-window validation and ordering across a reconnect add about 2 kB.
  // The mark of a message the person took back is about 0.1 kB.
  // Ordering a repaired transcript across gaps adds less than 0.5 kB to
  // this unminified entry. Keeping queued asks with their conversation and
  // withdrawing abandoned asks adds about 1,700 characters. Release tarball
  // and gzip limits are checked separately.
  // Telling that a server has stopped answering, before its link is dropped, adds about 2 kB.
  // The shorter pause while no connection opens at all is about 0.4 kB.
  // Coming back in time on a network that drops every few seconds adds about 0.9 kB.
  // Keeping a history page for the accepted session, and for the next one, adds about 0.6 kB.
    expect(entry.text.length).toBeLessThan(128_000)
}, 30_000)

// scripts/pack.mjs leaves every other package external, so an import of one that
// the archive does not hold would break the library only for those who install it.
it('takes nothing for its published entries that the packed archive lacks', async () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { exports: Record<string, { default: string }> }
  const result = await build({
    entryPoints: Object.values(manifest.exports).map((entry) => path.join(root, `${path.basename(entry.default, '.js')}.ts`)),
    bundle: true,
    write: false,
    outdir: 'out',
    format: 'esm',
    platform: 'neutral',
    logLevel: 'silent',
    metafile: true,
  })
  const inputs = Object.keys(result.metafile!.inputs)
  expect(inputs.filter((file) => !/(^|\/)packages\/(client|submission-contract|elicitation-contract)\//.test(file))).toEqual([])
}, 30_000)

it('type-checks with neither Node nor DOM types', () => {
  const file = path.join(root, 'tsconfig.json')
  const config = ts.readConfigFile(file, (name) => ts.sys.readFile(name))
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root)
  const program = ts.createProgram(parsed.fileNames, parsed.options)
  const problems = ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
  expect(problems).toEqual([])
}, 60_000)
