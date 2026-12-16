import '/source/extensions/claude-bridge/packages/test-support/setup.mjs'
import { cp, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import path from 'node:path'

if (process.platform !== 'linux' || process.env.BRIDGEWEB_ACC_CONTAINER !== '1') throw new Error('Linux acceptance container required')
// Copy only source roots into the disposable Linux filesystem. Never use host
// node_modules, build outputs, Git metadata, dotenv or credential files.
const roots = JSON.parse(await readFile(new URL('./container-sources.json', import.meta.url), 'utf8'))
const excluded = /^(node_modules|dist|\.git|test-results|playwright-report)$|^\.env|\.(log.*|pem|key)$/
for (const relative of roots) {
  await cp(path.join('/source', relative), path.join('/opt/bridge', relative), {
    recursive: true,
    filter: async source => {
      if (excluded.test(path.basename(source))) return false
      // cp's verbatimSymlinks must not give the source mount any write route.
      return !(await lstat(source)).isSymbolicLink()
    },
  })
}
async function run(args, cwd, executable = 'npm') {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, stdio: 'inherit' })
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Build failed')))
  })
}
const workspace = '/opt/bridge/extensions/claude-bridge/workspace'
await run(['run', 'build'], workspace)
const webview = '/opt/bridge/extensions/claude-bridge/webview'
await run(['run', 'build:browser'], webview)
await mkdir('/reports', { recursive: true })
const mode = process.argv[2]
if (!['fixture', 'live', 'credentials'].includes(mode)) throw new Error('Expected fixture, live or credentials')
if (mode === 'fixture') {
  process.env.BRIDGEWEB_ACC_RUN = randomUUID()
  await writeFile('/reports/fixture.tap', '', { mode: 0o600 })
  const out = path.join(webview, 'dist/engine-icons-fixture')
  await run(['build', '--mode', 'engine-icons-fixture', '--outDir', out], webview, path.join(webview, 'node_modules/.bin/vite'))
  process.env.BRIDGE_ENGINE_ICONS_FIXTURE = path.join(out, 'test/engine-icons.html')
}
const args = mode !== 'fixture'
  ? [`acceptance/${mode === 'credentials' ? 'credentials' : 'run'}.mjs`, '--report-dir', '/reports', '--server-origin', 'http://host.containers.internal:3462', ...process.argv.slice(3)]
  // Each file starts its own Chromium and host. Node defaults to CPU count
  // minus one, exhausting Podman's 2048 tasks on high-core machines.
  : ['--test', '--test-concurrency=6', '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=tap', '--test-reporter-destination=/reports/fixture.tap', ...((await readdir(path.join(workspace, 'test'))).filter(n => n.endsWith('.smoke.mjs')).map(n => `test/${n}`))]
args.unshift('--import', '../packages/test-support/setup.mjs')
const child = spawn('node', args, { cwd: workspace, stdio: ['ignore', 'inherit', 'inherit'] })
child.once('error', () => { process.exitCode = 1 })
const code = await new Promise(resolve => child.once('close', resolve))
if (mode === 'fixture' && code === 0) {
  const { summarizeFixtures } = await import(path.join(workspace, 'acceptance/fixture-summary.mjs'))
  const summary = await summarizeFixtures('/reports')
  await writeFile('/reports/fixture-coverage.json', JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 })
}
process.exitCode = code ?? 1
