import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const pluginId = 'example@fixture'
const handler = { type: 'command', command: 'echo fixture-ok', host: 'local' }
const template = { id: 'example', event: 'Stop', handler }
async function prepare({ root, home }) {
  async function put(file, data) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(data))
  }
  const plugin = path.join(home, '.claude/plugins/cache/example')
  const hooks = { Stop: [{ hooks: [handler] }] }
  await put(path.join(plugin, '.claude-plugin/plugin.json'), { name: 'example', hooks })
  await put(path.join(home, '.claude/plugins/installed_plugins.json'), {
    version: 2, plugins: { [pluginId]: [{ installPath: plugin }] },
  })
  await put(path.join(home, '.claude/settings.json'), { enabledPlugins: { [pluginId]: true } })
  await put(path.join(root, '.claude/settings.json'), { hooks })
}

test('workspace hooks retain settings, execute locally and report rejected clears', { timeout: 30000 }, async t => {
  const evidence = fixtureEvidence('hooks', {
    edit: {
      ids: ['api:getCwd', 'invoke:get-cwd', 'api:hooksList', 'invoke:hooks:list', 'api:hooksListAll', 'invoke:hooks:list-all',
        'api:hooksSave', 'invoke:hooks:save', 'api:hooksDelete', 'invoke:hooks:delete',
        'api:hooksSetEnabled', 'invoke:hooks:set-enabled', 'api:hooksCopy', 'invoke:hooks:copy'],
      assertion: 'Create, update and delete preserve unrelated settings, distinguish three sources and reject stale indices; a hook of Claude Code is turned off and copied without a change of its file',
    },
    local: {
      ids: ['api:hooksTest', 'invoke:hooks:test'],
      assertion: 'A real local shell returns the exact command output without a server test request',
    },
    review: {
      ids: ['api:hooksListPendingPluginApprovals', 'invoke:hooks:list-pending-plugin-approvals',
        'api:hooksGetPluginApproval', 'invoke:hooks:get-plugin-approval', 'api:hooksSetPluginApproval', 'invoke:hooks:set-plugin-approval',
        'api:onPluginHooksReviewed', 'event:plugin-hooks:reviewed', 'api:pluginCompatibility', 'invoke:plugins:compatibility',
        'api:onPluginCompatibilityChanged', 'event:plugins:compatibility-changed'],
      assertion: 'The pending installed plugin and the opened project leave the review queue after their exact handler hashes are accepted; the kept compatibility report and the page are told about the plugin',
    },
    library: {
      ids: ['api:hooksGetLibrary', 'invoke:hooks:get-library', 'api:hooksInstallTemplate', 'invoke:hooks:install-template',
        'api:hooksActive', 'invoke:hooks:active', 'api:hooksGetLog', 'invoke:hooks:get-log', 'api:hooksClearLog', 'invoke:hooks:clear-log'],
      assertion: 'The fixture library installs a handler, session lookup and limited log resolve, failed clear keeps the log until retry',
    },
  })
  let cleared = false, fail = true
  const requests = []
  const fixture = await previewFixture(t, { prepare, onSync(req, res) {
    req.resume()
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(req.url.includes('/compatibility') ? { scope: { kind: 'user' }, plugins: [], versions: { server: 'fixture', engines: {} } } : { ok: true }))
  }, onHooks(req, res) {
    requests.push(req.url)
    const send = data => res.end(JSON.stringify(data))
    if (req.url === '/api/hooks/library') return send({ templates: [template] })
    if (req.url === '/api/hooks/active/chat-a') return send({ hooks: [template] })
    if (req.url === '/api/hooks/log?limit=1') return send({ entries: cleared ? [] : [{ hookId: 'one' }] })
    if (req.url === '/api/hooks/log/clear' && req.method === 'POST') {
      if (fail) { fail = false; res.statusCode = 503 } else cleared = true
      return send({ ok: cleared })
    }
    res.statusCode = 404
    res.end()
  } })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  const call = (name, ...args) => page.evaluate(([name, args]) => window.kaminBridge[name](...args), [name, args])
  await evidence.prove('edit', async () => {
    const cwd = await call('getCwd')
    assert.equal(cwd, fixture.root)
    const draft = { event: 'Stop', handler }
    assert.equal((await call('hooksSave', draft)).ok, true)
    const all = await call('hooksListAll', cwd)
    assert.deepEqual(all.hooks.map(row => row.source.kind).sort(), ['plugin', 'project', 'user'])
    const index = { matcherIdx: 0, handlerIdx: 0 }
    assert.equal((await call('hooksSave', { ...draft, index, handler: { ...handler, command: 'echo changed' } })).ok, true)
    assert.equal((await call('hooksList')).hooks.Stop[0].hooks[0].command, 'echo changed')
    assert.equal((await call('hooksDelete', 'Stop', 0, -1)).ok, false)
    assert.equal((await call('hooksDelete', 'Stop', 0, 0)).ok, true)
    assert.equal((await call('hooksSave', { ...draft, index })).ok, false)
    assert.deepEqual((await call('hooksList')).hooks, {})
    const settings = path.join(cwd, 'home/.claude/settings.json')
    const theirs = { enabledPlugins: { [pluginId]: true }, hooks: { Stop: [{ hooks: [{ ...handler, command: 'echo theirs' }] }] } }
    await writeFile(settings, JSON.stringify(theirs))
    const other = async () => (await call('hooksList')).others[0]
    const { id } = await other()
    assert.equal((await call('hooksSetEnabled', id, false)).ok, true)
    assert.equal((await other()).enabled, false)
    assert.equal((await call('hooksSetEnabled', id, true)).ok, true)
    assert.equal((await call('hooksCopy', id)).ok, true)
    assert.equal((await call('hooksList')).hooks.Stop[0].hooks[0].command, 'echo theirs')
    assert.equal((await call('hooksDelete', 'Stop', 0, 0)).ok, true)
    assert.equal((await other()).enabled, false)
    assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), theirs)
    await writeFile(settings, JSON.stringify({ enabledPlugins: theirs.enabledPlugins }))
  })
  await evidence.prove('local', async () => {
    const reply = await call('hooksTest', { event: 'Stop', handler })
    assert.equal(reply.effectiveHost, 'local')
    assert.equal(reply.result.exitCode, 0)
    assert.equal(reply.result.stdout.trim(), 'fixture-ok')
    assert.ok(!requests.includes('/api/hooks/test'))
  })
  await evidence.prove('review', async () => {
    const projectId = `project:${fixture.root}`
    const pending = await call('hooksListPendingPluginApprovals')
    const item = pending.find(row => row.pluginId === pluginId)
    const hash = item.hooks[0].hash
    assert.ok(hash)
    const report = await call('pluginCompatibility', { read: 'settled' })
    assert.deepEqual(report.state.waiting.map(row => row.pluginId), [pluginId])
    assert.deepEqual(await call('pluginCompatibility', { read: 'ready', version: report.version }), { version: report.version, unchanged: true })
    await page.evaluate(() => {
      window.compatibilityChanged = 0
      window.kaminBridge.onPluginCompatibilityChanged(() => window.compatibilityChanged++)
      window.reviewed = []
      window.kaminBridge.onPluginHooksReviewed(id => window.reviewed.push(id))
    })
    assert.equal((await call('hooksSetPluginApproval', pluginId, [hash])).ok, true)
    await page.waitForFunction(id => window.reviewed.includes(id), pluginId)
    await page.waitForFunction(() => window.compatibilityChanged > 0)
    // The upload of the review publishes the project too: its own hooks join
    // the queue then, and the kept report follows without being asked again.
    let waiting = []
    for (const until = Date.now() + 6000; Date.now() < until && waiting.join() !== projectId;)
      waiting = (await call('pluginCompatibility', { read: 'settled' })).state.waiting.map(row => row.pluginId)
    assert.deepEqual(waiting, [projectId])
    assert.ok((await call('hooksGetPluginApproval', pluginId)).hashes.includes(hash))
    const [project, ...others] = await call('hooksListPendingPluginApprovals')
    assert.deepEqual(others, [])
    assert.equal(project.pluginId, projectId)
    assert.equal((await call('hooksSetPluginApproval', project.pluginId, project.hooks.map(row => row.hash))).ok, true)
    assert.deepEqual(await call('hooksListPendingPluginApprovals'), [])
  })
  await evidence.prove('library', async () => {
    assert.deepEqual((await call('hooksGetLibrary')).templates, [template])
    assert.equal((await call('hooksInstallTemplate', template.id)).ok, true)
    assert.deepEqual((await call('hooksList')).hooks.Stop[0].hooks, [handler])
    assert.deepEqual((await call('hooksActive', 'chat-a')).hooks, [template])
    assert.equal((await call('hooksClearLog')).ok, false)
    assert.deepEqual((await call('hooksGetLog', 1)).entries, [{ hookId: 'one' }])
    assert.equal((await call('hooksClearLog')).ok, true)
    assert.deepEqual((await call('hooksGetLog', 1)).entries, [])
  })
  await writeFixture(t, browser, 'hooks', { checks: evidence.finish() })
})
