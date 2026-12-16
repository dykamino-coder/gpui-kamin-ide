// One Linux browser run; repository input is read-only, outputs are copied out.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const lock = JSON.parse(await fs.readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
const version = lock.packages['node_modules/playwright'].version
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a released Playwright version')
const name = `bridgeweb-acc-browser-${randomUUID()}`
const output = process.env.BRIDGE_BROWSER_OUTPUT ?? await fs.mkdtemp(path.join(os.tmpdir(), 'bridgeweb-acc-browser-'))
await fs.mkdir(output, { recursive: true })
// CI exports evidence under runner.temp, inside the runner's real home. Prepare
// that harness-owned directory before guarding test code and its descendants.
await import('../../packages/test-support/setup.mjs')
const run = args => spawnSync('podman', args, { stdio: 'inherit', windowsHide: true })
const script = `set -eu
mkdir -p /tmp/task/extensions/claude-bridge /tmp/browser-output /workspace
mkdir -p /tmp/task/builtin-extensions/claude-bridge
cp /source/builtin-extensions/claude-bridge/package.json /tmp/task/builtin-extensions/claude-bridge/package.json
cp /source/builtin-extensions/claude-bridge/chat.html /tmp/task/builtin-extensions/claude-bridge/chat.html
cp -r /source/builtin-extensions/claude-bridge/pages /tmp/task/builtin-extensions/claude-bridge/pages
mkdir -p /tmp/task/src/kamin-host
cp /source/src/kamin-host/rolling-log.ts /tmp/task/src/kamin-host/rolling-log.ts
mkdir -p /tmp/task/src/kamin-host/services
cp /source/src/kamin-host/services/pty-sessions.ts /source/src/kamin-host/services/shells.ts /tmp/task/src/kamin-host/services/
cd /source/extensions/claude-bridge
tar --exclude=node_modules --exclude=dist -cf - extension webview browser-client workspace packages server/src/shared server/src/ui/src/lib | tar -xf - -C /tmp/task/extensions/claude-bridge
# The plain Playwright image lacks both shell and search tools used by the workspace.
curl --fail --silent --show-error --location --retry 3 \
  https://packages.microsoft.com/config/ubuntu/24.04/packages-microsoft-prod.deb -o /tmp/microsoft.deb
dpkg -i /tmp/microsoft.deb
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends powershell
pwsh -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()'
sh workspace/install-ripgrep.sh
cp -a /ms-playwright /tmp/bridgeweb-playwright
cd /tmp/task/extensions/claude-bridge/extension
npm ci --no-audit --no-fund
cd ../webview
npm ci --no-audit --no-fund
npm run build:browser
node_modules/.bin/vite build --mode engine-icons-fixture --outDir dist/engine-icons-fixture
export BRIDGE_ENGINE_ICONS_FIXTURE="$PWD/dist/engine-icons-fixture/test/engine-icons.html"
export BRIDGE_ENGINE_ICONS_SHOTS=/tmp/browser-output/engine-icons
cd ../workspace
npm ci --no-audit --no-fund
# Runtime bundles only: declarations need the root dependencies, absent here.
node build.mjs --no-types
result=0
npm run test:browser > /tmp/browser-output/tests.log 2>&1 || result=$?
cat /tmp/browser-output/tests.log
exit $result
`
const created = run(['create', '--name', name, '--mount', `type=bind,source=${repo},target=/source,readonly`,
  '--env', 'PLAYWRIGHT_SKIP_BROWSER_GC=1', '--env', 'PLAYWRIGHT_BROWSERS_PATH=/tmp/bridgeweb-playwright',
  '--env', 'BRIDGE_BROWSER_SCREENSHOT=/tmp/browser-output/bridge-browser-fixture.png',
  '--env', 'BRIDGE_PREVIEW_ROOT=/workspace',
  `mcr.microsoft.com/playwright:v${version}-noble`, 'sh', '-lc', script])
if (created.error || created.status !== 0) throw new Error('Could not create the browser test container')
try {
  const result = run(['start', '--attach', name])
  const copied = run(['cp', `${name}:/tmp/browser-output/.`, path.resolve(output)])
  console.log(`Browser evidence: ${path.resolve(output)}`)
  process.exitCode = result.error || result.status !== 0 || copied.error || copied.status !== 0 ? 1 : 0
} finally {
  if (run(['rm', name]).status !== 0) process.exitCode = 1
}
