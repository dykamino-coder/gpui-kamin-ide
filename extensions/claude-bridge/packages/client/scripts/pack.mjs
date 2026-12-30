// Packs @kamin/bridge-client as a program outside this repository gets it: the
// GitHub Release asset kaminide-bridge-client-<version>.tgz, one tarball with
// its dependencies @kamin/bridge-submissions and @kamin/bridge-elicitation (the
// session socket's question relay contract) bundled inside (all names are
// private and never published to a registry). Then proves that tarball on its
// own: a clean project in a temporary folder installs only that file
// (offline), type-checks the headless example against the public entry,
// compiles it, runs the ./http and ./transcript probes, bundles the browser
// example for the browser, and fails to type-check an import of an internal
// name.
//
//   node scripts/pack.mjs [--version <semver>] [--out <dir> | <dir>] [--browser-client <tgz>]
//
// <version> defaults to the Bridge server version of this checkout (the
// release's other embedding packages carry the same one). The last stdout line
// is JSON: { consumer, runner, tarball }. Run it with HOME/USERPROFILE set to a
// folder of your own: npm writes its cache there.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runNpm } from '../../pack-npm.mjs'

const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packages = path.dirname(client)
const submissions = path.join(packages, 'submission-contract')
const elicitation = path.join(packages, 'elicitation-contract')
const bridge = path.dirname(packages)

const option = (name) => {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`)
  return value
}
const positional = process.argv.slice(2).find((arg, i, all) => !arg.startsWith('--') && !all[i - 1]?.startsWith('--'))
const out = path.resolve(option('--out') ?? positional ?? mkdtempSync(path.join(os.tmpdir(), 'bridge-client-packed-')))
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const serverVersion = readJson(path.join(bridge, 'server', 'package.json')).version
const version = option('--version') ?? serverVersion
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/.test(version)) throw new Error('--version must be semver')
const asset = `kaminide-bridge-client-${version}.tgz`

function tool(file) {
  for (const app of ['extension', 'server']) {
    try { return createRequire(path.join(bridge, app, 'package.json')).resolve(file) } catch { /* next */ }
  }
  throw new Error(`${file} is not installed in extension/ or server/`)
}
const tsc = tool('typescript/bin/tsc')
const env = { ...process.env, npm_config_cache: path.join(out, 'npm-cache'), npm_config_update_notifier: 'false' }
const options = cwd => ({ cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const run = (args, cwd) => execFileSync(process.execPath, args, options(cwd))
const npm = (args, cwd) => runNpm(args, options(cwd))

// 1. Declarations and ESM in dist/, the dependency first.
for (const dir of [submissions, elicitation, client]) {
  rmSync(path.join(dir, 'dist'), { recursive: true, force: true })
  run([tsc, '-p', 'tsconfig.build.json'], dir)
}

// Keep the public entry points separate. Share their implementation chunks so
// a consumer loading the composer and session sees a single copy of each class.
// TypeScript emits the declarations, including documentation and private types.
const { build } = createRequire(tool('esbuild/package.json'))('esbuild')
async function packDist(source, target, names) {
  const dist = path.join(source, 'dist')
  cpSync(dist, path.join(target, 'dist'), { recursive: true, filter: file => !file.endsWith('.js') })
  await build({
    absWorkingDir: dist,
    entryPoints: names.map(name => name + '.js'),
    outdir: path.join(target, 'dist'),
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    bundle: true,
    splitting: true,
    packages: 'external',
    minifySyntax: true,
    minifyWhitespace: true,
    charset: 'utf8',
    tsconfigRaw: {},
  })
}

// 2. The release tarball, staged: the client's dist/ and README with
//    @kamin/bridge-submissions and @kamin/bridge-elicitation (their dist/ and
//    manifests) bundled under node_modules, so `npm install <file>` needs no registry. Both manifests
//    keep `private: true`, which blocks an accidental registry publish.
const stage = path.join(out, 'stage')
rmSync(stage, { recursive: true, force: true })
const bundled = path.join(stage, 'node_modules', '@kamin', 'bridge-submissions')
const entries = Object.values(readJson(path.join(client, 'package.json')).exports)
await packDist(client, stage, entries.map(entry => path.basename(entry.default, '.js')))
cpSync(path.join(client, 'README.md'), path.join(stage, 'README.md'))
await packDist(submissions, bundled, ['index'])
const submissionsManifest = readJson(path.join(submissions, 'package.json'))
writeFileSync(path.join(bundled, 'package.json'), JSON.stringify(submissionsManifest, null, 2) + '\n')
// The repository resolves the relay contract from its source; the bundled copy names its dist/.
const relayBundled = path.join(stage, 'node_modules', '@kamin', 'bridge-elicitation')
await packDist(elicitation, relayBundled, ['index'])
const { exports: _sourceExports, ...relayManifest } = readJson(path.join(elicitation, 'package.json'))
writeFileSync(path.join(relayBundled, 'package.json'), JSON.stringify({
  ...relayManifest,
  exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
  files: ['dist'],
}, null, 2) + '\n')
writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
  ...readJson(path.join(client, 'package.json')),
  version,
  dependencies: { '@kamin/bridge-submissions': submissionsManifest.version, '@kamin/bridge-elicitation': relayManifest.version },
  bundleDependencies: ['@kamin/bridge-submissions', '@kamin/bridge-elicitation'],
  bridge: { server: serverVersion },
}, null, 2) + '\n')
const tarballs = path.join(out, 'tarballs')
rmSync(tarballs, { recursive: true, force: true })
mkdirSync(tarballs, { recursive: true })
const [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', tarballs], stage))
const leaked = packed.files.map((f) => f.path).filter((f) =>
  !/^(dist\/.*\.(js|d\.ts)|package\.json|README\.md|node_modules\/@kamin\/bridge-(submissions|elicitation)\/(dist\/.*\.(js|d\.ts)|package\.json))$/.test(f) ||
  /^dist\/(host|node)\b/.test(f))
if (leaked.length) throw new Error(`The client tarball packs files outside its public dist: ${leaked.join(', ')}`)
for (const name of ['@kamin/bridge-submissions', '@kamin/bridge-elicitation'])
  if (!packed.bundled?.includes(name)) throw new Error(`${name} is not bundled in the client tarball`)
const tarball = path.join(tarballs, asset)
renameSync(path.join(tarballs, packed.filename), tarball)

// 3. A clean project with nothing but the release tarball.
const consumer = path.join(out, 'consumer')
rmSync(consumer, { recursive: true, force: true })
mkdirSync(path.join(consumer, 'src'), { recursive: true })
writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'packed-consumer', private: true, type: 'module' }, null, 2))
npm(['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', tarball], consumer)
for (const file of ['headless.ts', 'run-headless.ts', 'browser.ts']) cpSync(path.join(client, 'examples', file), path.join(consumer, 'src', file))
cpSync(path.join(client, 'test', 'composer-probe.fixture.ts'), path.join(consumer, 'src', 'composer-probe.ts'))
// The adapter must accept a browser's actual DOM socket in strict mode.
writeFileSync(
  path.join(consumer, 'src', 'socket-probe.ts'),
  `import { webSocketFactory, webSocketPort } from '@kamin/bridge-client'
webSocketFactory(WebSocket)
webSocketPort(url => new WebSocket(url))
`,
)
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
  `import { conversationRecordKind, ConversationMessageCounter, countConversationMessages, isSubagentRecord } from '@kamin/bridge-client/transcript'
import { activeBranchIds, isMainChatUserEntry, AgentHistoryIndex, MessageDisplay, orderEntries, lineEngine, appendStreamingText, mergeSubmissionRows, pendingSubmissionRows, type PendingSubmission, type JsonlEntry } from '@kamin/bridge-client/transcript'
import { AGENT_ENGINES, WIRE, agreeWire, type ClientMessage } from '@kamin/bridge-client/protocol'
const channel: ClientMessage['type'] = 'session:interrupt'
if (!channel || !AGENT_ENGINES.includes('codex') || !agreeWire('session', WIRE.session).ok) throw new Error('session protocol')
const entry = { __streaming: true, message: { id: 'm', content: [{ type: 'text', text: 'a' }] } }
const grown = appendStreamingText(entry, { msgId: 'm', blockIdx: 0, appendText: 'b', kind: 'text' })
const record: JsonlEntry = { type: 'assistant', uuid: 'a', parentUuid: 'q', engine: 'codex',
  message: { content: [{ type: 'tool_use', name: 'Agent', id: 'call', input: {} }] } }
const rows = orderEntries<JsonlEntry>([record, { type: 'user', uuid: 'q' }])
if (!activeBranchIds(rows)?.has('q') || rows.filter(isMainChatUserEntry).length !== 1) throw new Error('transcript branch')
const child: JsonlEntry = { type: 'assistant', agentId: 'helper', uuid: 'agent', message: { content: 'Child' } }
const prompt: JsonlEntry = { type: 'user', uuid: 'prompt', message: { content: 'Question' } }
const counter = new ConversationMessageCounter()
if (!isSubagentRecord(child) || conversationRecordKind(child) !== 'teammate') throw new Error('child delivery')
if (counter.add(prompt) !== 1 || ConversationMessageCounter.resume(counter.checkpoint()).add(prompt) !== 0 ||
    countConversationMessages([prompt, record, child, prompt]) !== 1) throw new Error('message counts')
const view = new MessageDisplay()
const shown = { uuid: 'r', type: 'assistant', message: { content: [{ type: 'text', text: 'stored' }] } }
view.set('tab', 'r', 'rendered')
if (view.project('tab', shown).message.content[0]?.text !== 'rendered' || shown.message.content[0]?.text !== 'stored') throw new Error('display override')
const agents = new AgentHistoryIndex()
for (const row of rows) agents.add(row)
if (rows[0]?.uuid !== 'q' || lineEngine(rows[1]) !== 'codex' || agents.links()[0]?.call !== 'call') throw new Error('agent history')
const send: PendingSubmission = { id: 's', text: 'hello', timestamp: '2026-01-01T00:00:00Z', state: 'queued', originatedHere: true, sentWhileReady: true }
const pending = pendingSubmissionRows([], [send])
const ordered = mergeSubmissionRows([entry], pending)
if (ordered[0] !== pending[0] || ordered[1] !== entry) throw new Error('optimistic send order')
if (pendingSubmissionRows([{ type: 'user', uuid: 'u', _ord: 1, message: { content: 'hello' } }], [send]).length) throw new Error('duplicate send')
if (!grown || entry.message.content[0]!.text !== 'ab' || record.type !== 'assistant') throw new Error('transcript entry')
`,
)
// And ./chat-view: a program folds a turn's steps as Bridge's page does.
writeFileSync(
  path.join(consumer, 'src', 'chat-view-probe.ts'),
  `import { createAgentTree, createPlanReader, displayRows, isTurnSteps, partitionAgents, readAgentRecords, RenderModels, retireStubs, showSnapshot, workedMs, type ChatRow } from '@kamin/bridge-client/chat-view'
import { orderEntries, type JsonlEntry } from '@kamin/bridge-client/transcript'
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString()
const records: JsonlEntry[] = [
  { type: 'user', uuid: 'q', timestamp: at(0), message: { role: 'user', content: 'Question' } },
  { type: 'assistant', uuid: 'c', parentUuid: 'q', timestamp: at(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } },
  { type: 'user', uuid: 'r', parentUuid: 'c', timestamp: at(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'text' }] } },
  { type: 'assistant', uuid: 'a', parentUuid: 'r', timestamp: at(5), message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Answer' }] } },
]
const rows: ChatRow[] = orderEntries([...records])
const shown = displayRows(new RenderModels().get('chat', rows, [], 0, 1), rows, undefined, false, {}).rows
const steps = shown[1]
if (shown.length !== 3 || !steps || !isTurnSteps(steps) || steps._turnSteps.tools !== 1 || workedMs(steps._turnSteps, 0) !== 4000)
  throw new Error('chat-view entry: ' + JSON.stringify(shown))
const live = showSnapshot(rows, { type: 'assistant', uuid: 's', __streaming: true, message: { id: 'm3', content: [{ type: 'text', text: 'Next' }] } }, 0)
if (live?.rows.length !== 5 || !retireStubs(live.rows, 1).streaming) throw new Error('chat-view entry: no streamed answer')
const agents = createAgentTree()
readAgentRecords(agents, [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'g', name: 'Agent', input: { description: 'Reader' } }] } }])
if (partitionAgents(agents, []).active.solo[0]?.name !== 'Reader') throw new Error('chat-view entry: no agent')
const plan = createPlanReader().read({ rows: [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'TaskCreate', input: { subject: 'Read' } }] } }] })
if (plan?.tasks[0]?.subject !== 'Read') throw new Error('chat-view entry: no plan')
`,
)
const compilerOptions = {
  target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', lib: ['ES2022', 'DOM'], types: [],
  strict: true, outDir: 'dist', rootDir: 'src',
}
writeFileSync(path.join(consumer, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['src'] }, null, 2))
run([tsc, '-p', '.'], consumer)
run([path.join('dist', 'composer-probe.js')], consumer)
run([path.join('dist', 'http-probe.js')], consumer)
run([path.join('dist', 'transcript-probe.js')], consumer)
run([path.join('dist', 'chat-view-probe.js')], consumer)

// 4. The browser example bundles for the browser from the installed package alone.
const browser = path.join(out, 'browser')
rmSync(browser, { recursive: true, force: true })
mkdirSync(browser)
cpSync(path.join(client, 'examples', 'browser.ts'), path.join(browser, 'browser.ts'))
await build({
  entryPoints: [path.join(browser, 'browser.ts')], bundle: true, format: 'esm', platform: 'browser',
  nodePaths: [path.join(consumer, 'node_modules')], outfile: path.join(browser, 'browser.js'), logLevel: 'silent',
})

// 5. The public entry has no internal names.
const probe = path.join(out, 'probe')
rmSync(probe, { recursive: true, force: true })
mkdirSync(probe)
writeFileSync(path.join(probe, 'internal.ts'), "import { SessionCore } from '@kamin/bridge-client'\nexport const core = SessionCore\n")
writeFileSync(path.join(probe, 'tsconfig.json'), JSON.stringify({ compilerOptions: { ...compilerOptions, noEmit: true, rootDir: '.', typeRoots: [] }, files: ['internal.ts'] }))
cpSync(path.join(consumer, 'package.json'), path.join(probe, 'package.json'))
cpSync(path.join(consumer, 'node_modules'), path.join(probe, 'node_modules'), { recursive: true })
const internal = spawnSync(process.execPath, [tsc, '-p', '.'], { cwd: probe, env, encoding: 'utf8' })
if (internal.status === 0 || !/SessionCore/.test(internal.stdout)) throw new Error('The packed public entry exports an internal name: ' + internal.stdout)

// Only after the standalone checks: the workspace socket ships in the browser SDK.
const browserClient = option('--browser-client')
if (browserClient) {
  npm(['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', path.resolve(browserClient)], consumer)
  const test = 'packed-wires.fixture.mjs'
  cpSync(path.join(client, 'test', test), path.join(consumer, test))
  execFileSync(process.execPath, ['--test', test], { cwd: consumer, env, stdio: ['ignore', 2, 2] })
}
console.log(JSON.stringify({ consumer, runner: path.join(consumer, 'dist', 'run-headless.js'), tarball }))
