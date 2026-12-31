import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

async function prepare({ root, home }) {
  async function put(file, value) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const dir = path.join(root, 'market')
  await put(path.join(home, '.kbridge/plugins/known_marketplaces.json'), {
    fixture: { installLocation: dir, source: { source: 'directory', path: dir }, autoUpdate: false },
  })
  const plugins = ['base', 'sample'].map(name => ({ name, source: './plugins/' + name }))
  await put(path.join(dir, '.claude-plugin/marketplace.json'), { name: 'fixture', plugins })
  await put(path.join(dir, 'plugins/base/.claude-plugin/plugin.json'), { name: 'base', version: '1.0.0' })
  const sample = path.join(dir, 'plugins/sample')
  await put(path.join(sample, '.claude-plugin/plugin.json'), {
    name: 'sample', version: '2.0.0', dependencies: ['base'],
    userConfig: { label: { type: 'string' }, privateValue: { type: 'string', sensitive: true } },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo sample' }] }] },
  })
  await put(path.join(sample, 'commands/demo.md'), 'Sample command')
  await put(path.join(sample, 'nested/node_modules/package/index.js'), 'dependency')
  await put(path.join(sample, 'nested/__pycache__/x.pyc'), 'left out')
}

test('local marketplace installs dependencies and refreshes without replacing an active copy', { timeout: 30000 }, async t => {
  const evidence = fixtureEvidence('plugins', {
    local: {
      ids: ['api:installLocalPlugin', 'invoke:plugins:install-local'],
      assertion: 'Folder picker cancels safely, rejects a marketplace root and installs a local plugin from its BOM manifest.',
    },
    auth: {
      ids: ['api:setMarketplaceAuth', 'invoke:plugins:set-marketplace-auth'],
      assertion: 'A directory rejects authentication. The Git source rotates and clears its token without exposing it to browser listing.',
    },
    marketplace: {
      ids: ['api:addMarketplace', 'invoke:plugins:add-marketplace', 'api:updateMarketplace', 'invoke:plugins:update-marketplace',
        'api:refreshAllMarketplaces', 'invoke:plugins:refresh-all-marketplaces', 'api:removeMarketplace',
        'invoke:plugins:remove-marketplace', 'api:onMarketplaceUpdated', 'event:marketplaces:updated'],
      assertion: 'Directory registration updates on request and in a filtered sweep, notifies the page and detaches without deleting its files',
    },
    retry: {
      ids: ['api:retryPluginSource', 'invoke:plugins:retry-plugin-source'],
      assertion: 'Retry resolves an existing inline source, says no of a plugin the marketplace does not list, and leaves the command',
    },
    browse: {
      ids: ['api:listMarketplaces', 'invoke:plugins:list-marketplaces', 'api:browseMarketplace', 'invoke:plugins:browse-marketplace',
        'api:browseNestedMarketplace', 'invoke:plugins:browse-nested-marketplace', 'api:onPluginsBrowseProgress',
        'event:plugins:browse-progress', 'api:getPluginSourcePath', 'invoke:plugins:get-source-path',
        'api:setMarketplaceAutoUpdate', 'invoke:plugins:set-marketplace-autoupdate'],
      assertion: 'Local catalog and nested view resolve the same two sources, finish progress and retain auto-update changes',
    },
    install: {
      ids: ['api:installPlugin', 'invoke:plugins:install', 'api:listInstalledPlugins', 'invoke:plugins:list-installed',
        'api:getPluginContents', 'invoke:plugins:get-contents', 'api:onPluginHooksAwaitingApproval', 'event:plugin-hooks:awaiting-approval'],
      assertion: 'One installation resolves the required plugin, copies the command with the dependencies of the plugin and without caches, and requests hook review',
    },
    options: {
      ids: ['api:getPluginOptionsSchema', 'invoke:plugins:get-options-schema', 'api:savePluginOptions', 'invoke:plugins:save-options'],
      assertion: 'Only the public value returns to the renderer and the synthetic private value stays out of settings',
    },
    extensions: {
      ids: ['api:listExtensions', 'invoke:extensions:list', 'api:checkExtensions', 'invoke:extensions:check',
        'api:onExtensionsChanged', 'event:extensions:changed', 'api:sendExtensionFolder', 'invoke:extensions:folder',
        'api:onExtensionProgress', 'event:extensions:progress',
        ...['install', 'update', 'enable', 'disable', 'remove'].flatMap(name => [`api:${name}Extension`, `invoke:extensions:${name}`])],
      assertion: 'The one list names the plugin with what it waits for and its command and tells of a change. A skill and a plugin go through install, switch, update and removal by id, and a skill sent as a folder keeps its files. A download from Git tells how far it is',
    },
    refresh: {
      ids: ['api:setPluginEnabled', 'invoke:plugins:set-enabled', 'api:uninstallPlugin', 'invoke:plugins:uninstall'],
      assertion: 'Dependency guards hold, refresh preserves disabled state and previous bytes, uninstall leaves source intact',
    },
  })
  const fixture = await previewFixture(t, { prepare })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  await page.evaluate(() => {
    window.updated = []
    window.kaminBridge.onMarketplaceUpdated(event => window.updated.push(event))
    window.progress = []
    window.reviews = []
    window.kaminBridge.onPluginsBrowseProgress(event => window.progress.push(event))
    window.kaminBridge.onPluginHooksAwaitingApproval(event => window.reviews.push(event))
  })
  const call = (name, ...args) => page.evaluate(([name, args]) => window.kaminBridge[name](...args), [name, args])
  const market = path.join(fixture.root, 'market')
  const source = path.join(market, 'plugins/sample')
  const id = 'sample@fixture'
  const text = dir => readFile(path.join(dir, 'commands/demo.md'), 'utf8')
  const names = rows => rows.map(p => p.name).sort()
  let previous
  await evidence.prove('marketplace', async () => {
    const local = path.join(fixture.root, 'local')
    await mkdir(local)
    const file = path.join(local, 'notes.txt')
    await writeFile(file, 'keep')
    const added = await call('addMarketplace', 'mine', local)
    assert.equal(added.installLocation, local)
    await assert.rejects(call('addMarketplace', null, market), /already a marketplace "fixture"/)
    const update = await call('updateMarketplace', 'mine')
    assert.ok(update.ok && update.lastUpdated && !update.changed)
    const result = await call('refreshAllMarketplaces')
    assert.deepEqual(result.results, [{ name: 'mine', ok: true, changed: false }])
    await page.waitForFunction(() => window.updated.some(e => e.name === 'mine' && e.ok))
    await call('removeMarketplace', 'mine')
    assert.deepEqual(names(await call('listMarketplaces')), ['fixture'])
    assert.equal(await readFile(file, 'utf8'), 'keep')
  })
  // The chat stays in the page behind Customize, with a window of its own for such questions.
  await call('addMarketplace', 'another', path.join(fixture.root, 'local'))
  await page.getByRole('button', { name: 'Customize', exact: true }).click()
  await page.locator('#sidebar-plugins-item').click()
  await page.getByRole('button', { name: 'Personal', exact: true }).click()
  // A paint-contained card used to cover the menu despite its opaque fill.
  await page.getByRole('button', { name: 'fixture', exact: true }).click()
  await page.locator('[data-plugin-slot]').first().waitFor()
  const actions = page.getByRole('button', { name: 'Actions for fixture', exact: true })
  const question = page.getByRole('dialog', { name: 'Remove marketplace?' })
  for (const keyboard of [false, true]) {
    if (keyboard) {
      await actions.press('Enter')
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
    } else {
      await actions.click()
      await page.getByRole('menuitem', { name: 'Remove', exact: true }).click()
    }
    await question.getByText('Remove the marketplace "fixture"').waitFor()
    await question.getByRole('button', { name: 'Cancel' }).click()
    await question.waitFor({ state: 'detached' })
    assert.equal(await actions.getAttribute('aria-expanded'), 'false')
  }
  const remove = async () => {
    await page.getByRole('button', { name: 'Actions for another', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Remove', exact: true }).click()
    await question.getByText('Remove the marketplace "another"').waitFor()
  }
  await remove()
  await question.getByRole('button', { name: 'Cancel' }).click()
  await question.waitFor({ state: 'detached' })
  assert.deepEqual(names(await call('listMarketplaces')), ['another', 'fixture'])
  await remove()
  await question.getByRole('button', { name: 'Remove' }).click()
  await question.waitFor({ state: 'detached' })
  await page.waitForFunction(async () => (await window.kaminBridge.listMarketplaces()).length === 1)
  await evidence.prove('retry', async () => {
    const missing = await call('retryPluginSource', 'missing', 'fixture')
    assert.equal(missing.ok, false)
    assert.equal((await call('retryPluginSource', 'sample', 'fixture')).ok, true)
    assert.equal(await text(source), 'Sample command')
  })
  await evidence.prove('browse', async () => {
    assert.equal((await call('listMarketplaces'))[0].autoUpdate, false)
    assert.equal((await call('setMarketplaceAutoUpdate', 'fixture', true)).ok, true)
    assert.equal((await call('listMarketplaces'))[0].autoUpdate, true)
    await call('setMarketplaceAutoUpdate', 'fixture', false)
    assert.deepEqual(names(await call('browseMarketplace', 'fixture')), ['base', 'sample'])
    assert.deepEqual(names(await call('browseNestedMarketplace', market)), ['base', 'sample'])
    assert.equal(await call('getPluginSourcePath', 'sample', 'fixture'), source)
    await page.waitForFunction(() => window.progress.some(e => e.done === 2 && e.total === 2 && e.current === null))
  })
  await evidence.prove('install', async () => {
    await call('installPlugin', 'sample', 'fixture', source)
    const plugins = await call('listInstalledPlugins')
    assert.deepEqual(names(plugins), ['base', 'sample'])
    previous = plugins.find(p => p.name === 'sample').installPath
    assert.equal(await text(previous), 'Sample command')
    assert.equal(await readFile(path.join(previous, 'nested/node_modules/package/index.js'), 'utf8'), 'dependency')
    await assert.rejects(readFile(path.join(previous, 'nested/__pycache__/x.pyc')), { code: 'ENOENT' })
    assert.equal((await call('getPluginContents', previous)).commands.length, 1)
    await page.waitForFunction(id => window.reviews.some(r => r.pluginId === id && r.hooks.length === 1), id)
  })
  await evidence.prove('options', async () => {
    assert.equal((await call('savePluginOptions', id, { label: 'public', privateValue: 'test-only-private' })).ok, true)
    const options = await call('getPluginOptionsSchema', id)
    assert.deepEqual(options.values, { label: 'public' })
    assert.deepEqual(options.sensitiveKeys, ['privateValue'])
    assert.ok(!(await readFile(path.join(fixture.root, 'home/.kbridge/settings.json'), 'utf8')).includes('test-only-private'))
  })
  await evidence.prove('extensions', async () => {
    const plugin = `plugin/${id}`
    const { version, items } = await call('listExtensions')
    const listed = items.find(item => item.id === plugin)
    assert.ok(listed.enabled && listed.problems.some(problem => problem.code === 'hooks-wait'))
    assert.ok(items.some(item => item.id === `${plugin}/command/demo` && item.from === `plugin:${id}`))
    await page.evaluate(() => {
      window.lists = []
      window.kaminBridge.onExtensionsChanged(version => window.lists.push(version))
    })
    assert.equal((await call('setPluginEnabled', id, false)).ok, true)
    await page.waitForFunction(version => window.lists.some(next => next !== version), version)
    const checked = await call('checkExtensions', { id: plugin })
    assert.equal(checked.items.find(item => item.id === plugin).enabled, false)
    assert.ok(!checked.items.some(item => item.id.startsWith(`${plugin}/`)))
    await assert.rejects(call('checkExtensions', { id: 'skill/none' }), /no extension/)
    assert.equal((await call('enableExtension', plugin)).item.enabled, true)
    assert.equal((await call('updateExtension', plugin)).item.enabled, true)
    const file = path.join(fixture.root, 'home/.kbridge/skills/tidy/SKILL.md')
    const skill = await call('installExtension', { skill: { name: 'Tidy', text: 'Clean the folder' } })
    assert.ok(skill.item.id === 'skill/tidy' && skill.item.enabled && skill.server.state)
    await assert.rejects(call('installExtension', { skill: { name: 'tidy', text: 'Another' } }), /already skill\/tidy/)
    assert.equal((await call('disableExtension', 'skill/tidy')).item.enabled, false)
    assert.match(await readFile(file, 'utf8'), /Clean the folder/)
    assert.equal((await call('removeExtension', 'skill/tidy')).item, null)
    await assert.rejects(readFile(file), { code: 'ENOENT' })
    const sent = await call('sendExtensionFolder', { op: 'begin', name: 'tidy' })
    await call('sendExtensionFolder', { op: 'write', id: sent, items: [['SKILL.md'], ['notes', 'more.md']]
      .map(path => ({ path, data: Buffer.from(path.at(-1)).toString('base64') })) })
    assert.equal((await call('installExtension', { folder: sent })).item.id, 'skill/tidy')
    assert.equal(await readFile(path.join(path.dirname(file), 'notes/more.md'), 'utf8'), 'more.md')
    await assert.rejects(call('installExtension', { folder: sent }), /expired/)
    await call('removeExtension', 'skill/tidy')
    // Git takes the invented address for the repository of this test.
    const repository = path.join(fixture.root, 'repository')
    await mkdir(repository)
    await writeFile(path.join(repository, 'SKILL.md'), 'From Git')
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args], { cwd: repository })
    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-qm', 'Fixture')
    await writeFile(path.join(fixture.root, 'home/.gitconfig'),
      `[url "file://${repository}"]\n\tinsteadOf = https://git.example.invalid/remote\n[protocol "file"]\n\tallow = always\n`)
    await page.evaluate(() => { window.arrived = []; window.kaminBridge.onExtensionProgress(event => window.arrived.push(event)) })
    assert.equal((await call('installExtension', { git: 'https://git.example.invalid/remote' })).item.id, 'skill/remote')
    await page.waitForFunction(() => window.arrived.some(e => e.of === 'https://git.example.invalid/remote' && e.percent === 100))
    await call('removeExtension', 'skill/remote')
    // The steps below know the copy that is installed now.
    previous = (await call('listInstalledPlugins')).find(p => p.name === 'sample').installPath
  })
  await evidence.prove('refresh', async () => {
    assert.equal((await call('setPluginEnabled', 'base@fixture', false)).ok, false)
    assert.equal((await call('setPluginEnabled', id, false)).ok, true)
    await writeFile(path.join(source, 'commands/demo.md'), 'Second copy')
    assert.equal((await call('updateExtension', `plugin/${id}`)).item.enabled, false)
    const cacheDir = (await call('listInstalledPlugins')).find(p => p.name === 'sample').installPath
    assert.equal(await text(previous), 'Sample command')
    assert.equal(await text(cacheDir), 'Second copy')
    assert.equal((await call('listInstalledPlugins')).find(p => p.name === 'sample').enabled, false)
    await call('uninstallPlugin', 'sample', 'fixture')
    assert.deepEqual(names(await call('listInstalledPlugins')), ['base'])
    assert.equal(await text(source), 'Second copy')
    await assert.rejects(text(cacheDir), { code: 'ENOENT' })
  })
  await evidence.prove('auth', async () => {
    const registry = path.join(fixture.root, 'home/.kbridge/plugins/known_marketplaces.json')
    const read = async () => JSON.parse(await readFile(registry, 'utf8'))
    const known = await read()
    assert.equal((await call('setMarketplaceAuth', 'fixture', { token: 'unused' })).ok, false)
    assert.deepEqual(await read(), known)
    known.remote = { source: { source: 'github', repo: 'example/catalog' }, autoUpdate: false }
    await writeFile(registry, JSON.stringify(known))
    for (const token of ['test-only-one', 'test-only-two@:/']) {
      assert.deepEqual(await call('setMarketplaceAuth', 'remote', { token }), { ok: true })
      const url = new URL((await read()).remote.source.url)
      assert.equal(decodeURIComponent(url.password), token)
      const rows = await call('listMarketplaces')
      assert.ok(!JSON.stringify(rows).includes('test-only'))
      assert.equal(new URL(rows.find(row => row.name === 'remote').source.url).password, '***')
    }
    assert.deepEqual(await call('setMarketplaceAuth', 'remote', null), { ok: true })
    assert.equal((await read()).remote.source.url, 'https://github.com/example/catalog.git')
  })
  await evidence.prove('local', async () => {
    const pick = async dir => {
      await page.evaluate(() => {
        window.localResult = window.kaminBridge.installLocalPlugin().catch(error => ({ error: error.message }))
      })
      if (dir) await page.getByLabel('Absolute container directory').fill(dir)
      await page.getByRole('button', { name: dir ? 'Select' : 'Cancel', exact: true }).click()
      return page.evaluate(() => window.localResult)
    }
    assert.equal(await pick(null), null)
    assert.match((await pick(market)).error, /marketplace/i)
    const dir = path.join(fixture.root, 'local-source')
    await mkdir(path.join(dir, '.claude-plugin'), { recursive: true })
    await writeFile(path.join(dir, '.claude-plugin/plugin.json'), '\uFEFF{"name":"standalone","version":"1.2.3"}')
    const installed = await pick(dir)
    assert.equal(installed.name, 'standalone')
    assert.equal(installed.version, '1.2.3')
    assert.equal(installed.marketplace, 'local')
    assert.deepEqual(names(await call('listInstalledPlugins')), ['base', 'standalone'])
    await call('uninstallPlugin', 'standalone', 'local')
    assert.deepEqual(names(await call('listInstalledPlugins')), ['base'])
  })
  await writeFixture(t, browser, 'plugins', { checks: evidence.finish() })
})
