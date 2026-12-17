// Packs @kamin/bridge-submissions and @kamin/bridge-client as a program outside
// this repository gets them, and proves the packed client on its own: a clean
// project in a temporary folder installs only the two tarballs (offline),
// type-checks the headless example against the public entry, compiles it, and
// fails to type-check an import of an internal name.
//
//   node scripts/pack.mjs [out dir]
//
// The last stdout line is JSON: { consumer, runner, tarballs }. Run it with
// HOME/USERPROFILE set to a folder of your own: npm writes its cache there.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packages = path.dirname(client)
const submissions = path.join(packages, 'submission-contract')
const bridge = path.dirname(packages)
const out = path.resolve(process.argv[2] ?? mkdtempSync(path.join(os.tmpdir(), 'bridge-client-packed-')))

function tool(file) {
  for (const app of ['extension', 'server']) {
    try { return createRequire(path.join(bridge, app, 'package.json')).resolve(file) } catch { /* next */ }
  }
  throw new Error(`${file} is not installed in extension/ or server/`)
}
const tsc = tool('typescript/bin/tsc')
// npm's CLI: the one running this script (npm_execpath), else the one installed with this node.
const npmCli = [
  process.env.npm_execpath,
  path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
].find((file) => file && /npm-cli\.js$/.test(file) && existsSync(file))
if (!npmCli) throw new Error('npm-cli.js not found next to ' + process.execPath)

const env = { ...process.env, npm_config_cache: path.join(out, 'npm-cache'), npm_config_update_notifier: 'false' }
const run = (args, cwd) => execFileSync(process.execPath, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const npm = (args, cwd) => run([npmCli, ...args], cwd)

// 1. Declarations and ESM in dist/, the dependency first.
for (const dir of [submissions, client]) {
  rmSync(path.join(dir, 'dist'), { recursive: true, force: true })
  run([tsc, '-p', 'tsconfig.build.json'], dir)
}

// 2. The tarballs: only dist/ (and the README); no host or Node module.
const tarballs = path.join(out, 'tarballs')
mkdirSync(tarballs, { recursive: true })
const packed = [submissions, client].map((dir) => JSON.parse(npm(['pack', '--json', '--pack-destination', tarballs], dir))[0])
for (const { name, files } of packed) {
  const leaked = files.map((f) => f.path).filter((f) => !/^(dist\/.*\.(js|d\.ts)|package\.json|README\.md)$/.test(f) || /^dist\/(host|node)\b/.test(f))
  if (leaked.length) throw new Error(`${name} packs files outside its public dist: ${leaked.join(', ')}`)
}

// 3. A clean project with nothing but the two tarballs.
const consumer = path.join(out, 'consumer')
rmSync(consumer, { recursive: true, force: true })
mkdirSync(path.join(consumer, 'src'), { recursive: true })
writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'packed-consumer', private: true, type: 'module' }, null, 2))
npm(['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', ...readdirSync(tarballs).map((f) => path.join(tarballs, f))], consumer)
for (const file of ['headless.ts', 'run-headless.ts']) cpSync(path.join(client, 'examples', file), path.join(consumer, 'src', file))
// The ./http entry resolves by its export map, types and runtime both.
writeFileSync(
  path.join(consumer, 'src', 'http-probe.ts'),
  `import { BridgeHttp, deleteConversationOnServer, type DeletionResult } from '@kamin/bridge-client/http'
const target: string = new BridgeHttp('http://127.0.0.1:9', undefined, { pinned: true }).target('/health')
const unset: DeletionResult = await deleteConversationOnServer({}, 'c')
if (target !== 'http://127.0.0.1:9/health' || unset.ok) throw new Error('http entry')
`,
)
// So does ./transcript, the wire model @kamin/bridge-contracts re-exports.
writeFileSync(
  path.join(consumer, 'src', 'transcript-probe.ts'),
  `import { appendStreamingText, type JsonlEntry } from '@kamin/bridge-client/transcript'
const entry = { __streaming: true, message: { id: 'm', content: [{ type: 'text', text: 'a' }] } }
const grown = appendStreamingText(entry, { msgId: 'm', blockIdx: 0, appendText: 'b', kind: 'text' })
const record: Pick<JsonlEntry, 'type'> = { type: 'assistant' }
if (!grown || entry.message.content[0]!.text !== 'ab' || record.type !== 'assistant') throw new Error('transcript entry')
`,
)
const compilerOptions = {
  target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', lib: ['ES2022', 'DOM'], types: [],
  strict: true, outDir: 'dist', rootDir: 'src',
}
writeFileSync(path.join(consumer, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['src'] }, null, 2))
run([tsc, '-p', '.'], consumer)
run([path.join('dist', 'http-probe.js')], consumer)
run([path.join('dist', 'transcript-probe.js')], consumer)

// 4. The public entry has no internal names.
const probe = path.join(out, 'probe')
rmSync(probe, { recursive: true, force: true })
mkdirSync(probe)
writeFileSync(path.join(probe, 'internal.ts'), "import { SessionCore } from '@kamin/bridge-client'\nexport const core = SessionCore\n")
writeFileSync(path.join(probe, 'tsconfig.json'), JSON.stringify({ compilerOptions: { ...compilerOptions, noEmit: true, rootDir: '.', typeRoots: [] }, files: ['internal.ts'] }))
cpSync(path.join(consumer, 'package.json'), path.join(probe, 'package.json'))
cpSync(path.join(consumer, 'node_modules'), path.join(probe, 'node_modules'), { recursive: true })
const internal = spawnSync(process.execPath, [tsc, '-p', '.'], { cwd: probe, env, encoding: 'utf8' })
if (internal.status === 0 || !/SessionCore/.test(internal.stdout)) throw new Error('The packed public entry exports an internal name: ' + internal.stdout)

console.log(JSON.stringify({ consumer, runner: path.join(consumer, 'dist', 'run-headless.js'), tarballs: readdirSync(tarballs) }))
