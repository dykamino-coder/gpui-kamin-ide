import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const run = promisify(execFile)
const git = (cwd, ...args) => run('git', [
  '-c', 'core.hooksPath=/dev/null', '-c', 'init.templateDir=',
  '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
], { cwd, timeout: 5000 })

async function put(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value))
}

async function commit(dir) {
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-m', 'Fixture update')
}

async function publish(dir, version, extra = {}) {
  await put(path.join(dir, '.claude-plugin/plugin.json'), { name: 'sample', version, ...extra })
  await commit(dir)
}

async function prepare({ root, home }) {
  const parent = path.join(root, 'parent')
  const remote = path.join(root, 'remote')
  const market = path.join(root, 'market')
  await git(root, 'init', '-b', 'main', parent)
  await put(path.join(parent, '.gitignore'), 'plugins/\n')
  await put(path.join(parent, '.claude-plugin/marketplace.json'), {
    name: 'fixture', plugins: [{ name: 'sample', source: { source: 'url', url: remote } }],
  })
  await commit(parent)
  await git(root, 'clone', parent, market)
  await git(root, 'init', '-b', 'main', remote)
  await put(path.join(remote, 'commands/before.md'), 'First command')
  await publish(remote, '1.0.0')
  await git(root, 'clone', remote, path.join(market, 'plugins/sample'))
  await put(path.join(home, '.claude/plugins/known_marketplaces.json'), {
    fixture: { installLocation: market, source: { source: 'git', url: parent }, autoUpdate: false },
  })
}

test('Git marketplace preserves a usable plugin on dependency failure and publishes a repaired revision once',
  { timeout: 30000 }, async t => {
    const fixture = await previewFixture(t, { prepare })
    const remote = path.join(fixture.root, 'remote')
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    await fixture.openPage(page)
    await page.evaluate(() => {
      window.reviews = []
      window.kaminBridge.onPluginHooksAwaitingApproval(event => window.reviews.push(event))
    })
    const call = (name, ...args) => page.evaluate(([key, values]) => window.kaminBridge[key](...values), [name, args])
    const current = async () => (await call('listInstalledPlugins')).find(p => p.name === 'sample').installPath
    const commands = async dir => (await call('listSkills')).filter(s => s.path?.startsWith(dir + '/')).map(s => path.basename(s.path)).sort()
    await call('installPlugin', 'sample', 'fixture', path.join(fixture.root, 'market/plugins/sample'))
    const old = await current()
    assert.deepEqual(await commands(old), ['before.md'])

    await put(path.join(remote, 'commands/after.md'), 'New command')
    await publish(remote, '2.0.0', { dependencies: ['missing'] })
    const failed = await call('updateMarketplace', 'fixture')
    assert.equal(failed.ok, false)
    assert.match(failed.error, /missing/)
    assert.equal(await current(), old)
    assert.deepEqual(await commands(old), ['before.md'])

    await publish(remote, '2.0.1', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo sample' }] }] } })
    const repaired = await call('updateMarketplace', 'fixture')
    assert.ok(repaired.ok && repaired.changed, repaired.error)
    const next = await current()
    assert.notEqual(next, old)
    assert.deepEqual(await commands(next), ['after.md', 'before.md'])
    assert.deepEqual(await commands(old), [])
    assert.equal((await call('getPluginContents', next)).commands.length, 2)
    await page.waitForFunction(() => window.reviews.some(r => r.pluginId === 'sample@fixture' && r.hooks.length === 1))
    const unchanged = await call('updateMarketplace', 'fixture')
    assert.ok(unchanged.ok && !unchanged.changed, unchanged.error)
    assert.equal(await current(), next)
    assert.equal(await page.evaluate(() => window.reviews.length), 1)
  })
