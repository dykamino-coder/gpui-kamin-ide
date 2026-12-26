import './linux-browser-only.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('workspace preferences survive restart and control actual chat notices', { timeout: 35000 }, async t => {
  const evidence = fixtureEvidence('preferences', {
    theme: { ids: ['api:setTheme', 'send:theme:set'],
      assertion: 'Toolbar changes the visible theme in both directions and sends the resolved value to Bridge.' },
    machine: { ids: ['api:getMachineId', 'invoke:get-machine-id'],
      assertion: 'Browser reads the sanitized machine and user name of its isolated host.' },
    sync: { ids: ['api:forceSync', 'invoke:sync:force'],
      assertion: 'Forced sync reports a project refusal and retries with fresh workspace instructions and host authorization.' },
    admin: { ids: ['api:serverVersion', 'invoke:bridge:server-version', 'route:bridge:server-version',
      'api:createToken', 'invoke:bridge:create-token', 'route:bridge:create-token', 'api:serverFetch', 'invoke:bridge:server-fetch'],
      assertion: 'The pinned adapter ignores client destinations, translates the credential placeholder and redacts upstream replies.' },
    host: { ids: ['api:getVersion', 'invoke:get-version', 'api:isVscodeAvailable', 'invoke:vscode:is-available'],
      assertion: 'The renderer caches the exact fixture version and detects no desktop editor.' },
    config: { ids: ['api:setConfig', 'invoke:set-config'],
      assertion: 'Updating the transcription model keeps the workspace endpoint and identity pinned.' },
    prompt: { ids: ['api:getBasePrompt', 'invoke:base-prompt:get', 'api:setBasePrompt', 'invoke:base-prompt:set'],
      assertion: 'Stored instructions reach a new chat and clearing them updates the running session without removing workspace instructions.' },
    preference: { ids: ['api:getNotifications', 'invoke:notifications:get', 'api:setNotifications', 'send:notifications:set'],
      assertion: 'Disabling background notifications survives a host restart, suppresses PushNotification and can be reversed immediately.' },
    demo: { ids: ['api:testNotification', 'invoke:notifications:test', 'event:workspace:effect', 'send:workspace:effect-result'],
      assertion: 'While muted the test notice still appears and Open returns the matching chat through the browser effect.' },
    picker: { ids: ['api:selectFolder', 'invoke:select-folder', 'send:workspace:effect-state'],
      assertion: 'The directory picker enters and leaves human wait under its own effect ID and returns the selected path.' },
    retire: { ids: ['event:workspace:effect-cancel', 'route:workspace:effect-cancel'],
      assertion: 'The ninth identical Open shortcut retires the oldest one by ID while the other eight remain actionable.' },
    warning: { ids: ['api:showNotification', 'send:show-notification'],
      assertion: 'Repeated warnings coalesce into one nonmodal notice and expire even with background notices disabled.' },
  })
  let opened, cancelled
  const pending = new Promise(resolve => { opened = resolve })
  const closed = new Promise(resolve => { cancelled = resolve })
  const uploads = []
  let refuse = false
  const fixture = await previewFixture(t, { conversations: true, onSync(req, res) {
    let body = ''
    req.setEncoding('utf8').on('data', chunk => { body += chunk }).on('end', () => {
      const scope = req.url.split('/').at(-1)
      uploads.push({ scope, method: req.method, authorized: req.headers.authorization === 'Bearer synthetic-preview-token',
        instructions: JSON.parse(body).agentsMd })
      if (refuse && scope === 'project') res.writeHead(503).end('fixture busy')
      else res.end('{"ok":true}')
    })
  }, onAdmin(req, res) {
    if (req.url === '/pending') {
      res.on('close', cancelled)
      res.write('pending')
      opened()
      return
    }
    let body = ''
    req.setEncoding('utf8').on('data', chunk => { body += chunk }).on('end', () => {
      const data = body ? JSON.parse(body) : {}
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/api/bridge-version') res.end(JSON.stringify({ version: 'fixture-server' }))
      else if (req.url === '/api/dashboard/tokens') res.end(JSON.stringify({ name: data.name, token: 'new-fixture' }))
      else res.end(JSON.stringify({ resolved: data.token === 'synthetic-preview-token', echo: data.token }))
    })
  } })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const themes = [], states = [], effects = [], retired = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      const frame = JSON.parse(payload.toString())
      if (frame.channel === 'theme:set') themes.push(frame.args[0])
      if (frame.channel === 'workspace:effect-state') states.push(frame.args)
    })
    socket.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(payload.toString())
      if (frame.channel === 'workspace:effect') effects.push(frame.args[0])
      if (frame.channel === 'workspace:effect-cancel') retired.push(frame.args[0])
    })
  })
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  await evidence.prove('host', async () => {
    await page.waitForFunction(() => window.kaminBridge.getVersion() === 'fixture')
    assert.equal(await page.evaluate(() => window.kaminBridge.isVscodeAvailable()), false)
  })
  await evidence.prove('theme', async () => {
    const read = () => page.evaluate(() => document.documentElement.dataset.theme)
    const initial = await read()
    for (const target of [initial === 'dark' ? 'light' : 'dark', initial]) {
      themes.length = 0
      await page.getByRole('button', { name: 'Toggle theme', exact: true }).click()
      assert.equal(await read(), target)
      await page.evaluate(() => window.kaminBridge.getConfig())
      assert.equal(themes.at(-1), target)
    }
  })
  await evidence.prove('machine', async () => {
    assert.equal(await page.evaluate(() => window.kaminBridge.getMachineId()), 'test-domain\\fixture-user')
  })
  await evidence.prove('sync', async () => {
    const sync = () => page.evaluate(() => window.kaminBridge.forceSync())
    const file = join(fixture.root, 'AGENTS.md')
    await writeFile(file, 'initial instructions')
    refuse = true
    const failed = await sync()
    assert.equal(failed.ok, false)
    assert.match(failed.error, /503/)
    assert.equal(failed.projectPath, fixture.root)
    assert.equal(uploads.at(-1).instructions, 'initial instructions')
    refuse = false
    uploads.length = 0
    await writeFile(file, 'updated instructions')
    assert.deepEqual(await sync(), { ok: true, projectPath: fixture.root })
    assert.deepEqual(uploads.map(item => item.scope), ['user', 'project'])
    assert.ok(uploads.every(item => item.method === 'POST' && item.authorized))
    assert.equal(uploads.at(-1).instructions, 'updated instructions')
  })
  await evidence.prove('admin', async () => {
    const actual = await page.evaluate(async () => {
      const b = window.kaminBridge
      const ignored = 'http://ignored.invalid'
      const version = await b.serverVersion(ignored)
      const created = await b.createToken(ignored, 'fixture-name')
      const resolved = await b.serverFetch(ignored, '/api/dashboard/tokens/resolve', {
        method: 'POST', body: JSON.stringify({ token: (await b.getConfig()).token }),
      })
      return { version, created, resolved }
    })
    assert.deepEqual(actual.version, { version: 'fixture-server' })
    assert.deepEqual(actual.created, { name: 'fixture-name', token: 'new-fixture' })
    assert.deepEqual(actual.resolved, { ok: true, status: 200, data: { resolved: true, echo: '[workspace credential]' } })
  })
  await evidence.prove('config', async () => {
    const original = await page.evaluate(() => window.kaminBridge.getConfig())
    const updated = await page.evaluate(async () => {
      const b = window.kaminBridge
      b.setConfig({ ...await b.getConfig(), whisperModel: 'fixture-model', serverUrl: 'ws://ignored.invalid', token: 'ignored' })
      return b.getConfig()
    })
    assert.equal(updated.serverUrl, original.serverUrl)
    assert.equal(updated.token, original.token)
    assert.equal(updated.whisperModel, 'fixture-model')
  })
  const notices = page.locator('.browser-notice')
  const enabled = () => page.evaluate(async () => (await window.kaminBridge.getNotifications()).backgroundToasts)
  const toggle = value => page.evaluate(backgroundToasts => window.kaminBridge.setNotifications({ backgroundToasts }), value)
  assert.equal(await enabled(), true)
  await toggle(false)
  assert.equal(await enabled(), false)
  assert.equal(await page.evaluate(() => window.kaminBridge.setBasePrompt('  Preserve the fixture  ')), true)
  await page.evaluate(() => { void window.kaminBridge.serverFetch('', '/pending').catch(() => {}) })
  const deadlineFor = message => sleep(3000, null, { ref: false }).then(() => assert.fail(message))
  await Promise.race([pending, deadlineFor('Missing pending request')])
  await page.goto('about:blank')
  // The connection must close well before the shared HTTP timeout (8 seconds).
  await Promise.race([closed, deadlineFor('Detached HTTP request still running')])
  await fixture.restart()
  await fixture.openPage(page)
  assert.equal(await enabled(), false)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const deadline = Date.now() + 6000
  let tab
  while (!tab?.conversationId) {
    assert.ok(Date.now() < deadline, 'Missing conversation')
    await sleep(50)
    tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  }
  await fixture.waitForPeer(tab.conversationId)
  await evidence.prove('prompt', async () => {
    const read = () => page.evaluate(() => window.kaminBridge.getBasePrompt())
    assert.equal(await read(), 'Preserve the fixture')
    const start = await fixture.wait(frame => frame.type === 'session:create')
    assert.ok(start.basePrompt.startsWith('Preserve the fixture'))
    assert.equal(await page.evaluate(() => window.kaminBridge.setBasePrompt('   ')), true)
    assert.equal(await read(), '')
    const update = await fixture.wait(frame => frame.type === 'session:update-base-prompt')
    assert.ok(update.basePrompt.length > 0)
    assert.equal(update.basePrompt, start.basePrompt.slice('Preserve the fixture'.length).trimStart())
  })
  const push = message => fixture.tool('PushNotification', { title: 'Fixture', message }, tab.conversationId)
  const muted = await push('Muted example')
  assert.match(muted.result.content[0].text, /skipped.*disabled/)
  await evidence.prove('demo', async () => {
    const result = await page.evaluate(id => {
      const bridge = window.kaminBridge
      bridge.onToastRoute(payload => { window.openedTab = payload.tabId })
      return bridge.testNotification('single', id)
    }, tab.id)
    assert.deepEqual(result, { ok: true })
    await notices.filter({ hasText: 'Test notification' }).getByRole('button', { name: 'Open' }).click()
    await page.waitForFunction(id => window.openedTab === id, tab.id)
    assert.equal(await notices.filter({ hasText: 'Muted example' }).count(), 0)
  })
  await evidence.prove('warning', async () => {
    await page.evaluate(() => {
      for (let i = 0; i < 2; i++) {
        window.kaminBridge.showNotification('warning', 'Fixture warning', 1200)
        window.kaminBridge.showNotification('error', 'Fixture failure')
      }
    })
    const warning = notices.filter({ hasText: 'Fixture warning' })
    await warning.getByLabel('2 occurrences').waitFor()
    assert.equal(await warning.evaluate(el => el.matches('.level-warning:not(:modal)')), true)
    await warning.waitFor({ state: 'detached', timeout: 4000 })
    const failure = notices.filter({ hasText: 'Fixture failure' })
    await failure.getByLabel('2 occurrences').waitFor()
    await failure.getByRole('button', { name: 'Dismiss' }).click()
    await failure.waitFor({ state: 'detached' })
  })
  await evidence.prove('preference', async () => {
    await toggle(true)
    assert.equal(await enabled(), true)
    const sent = await push('Visible again')
    assert.equal(sent.result.content[0].text, 'Notification sent.')
    await notices.filter({ hasText: 'Visible again' }).waitFor()
  })
  await notices.filter({ hasText: 'Visible again' }).getByRole('button', { name: 'Dismiss' }).click()
  await evidence.prove('picker', async () => {
    await page.evaluate(() => { window.folderResult = window.kaminBridge.selectFolder() })
    const folder = page.getByLabel('Absolute container directory')
    assert.equal(await folder.inputValue(), fixture.root)
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    assert.equal(await page.evaluate(() => window.folderResult), fixture.root)
    const request = effects.find(e => e.operation === 'container-folder')
    assert.ok(request?.id)
    assert.deepEqual(states.filter(([id]) => id === request.id), [[request.id, true], [request.id, false]])
  })
  await evidence.prove('retire', async () => {
    const offset = effects.length
    const demo = notices.filter({ hasText: 'Test notification' })
    await page.evaluate(id => window.kaminBridge.testNotification('single', id), tab.id)
    await demo.waitFor()
    await demo.evaluate(el => { window.oldest = el })
    await page.evaluate(async id => {
      for (let i = 0; i < 8; i++) await window.kaminBridge.testNotification('single', id)
    }, tab.id)
    await page.waitForFunction(() => !window.oldest.isConnected)
    await demo.nth(7).waitFor()
    const batch = effects.slice(offset).filter(e => e.operation === 'message' && e.payload.text.includes('Test notification'))
    assert.equal(batch.length, 9)
    assert.deepEqual(batch.filter(e => retired.includes(e.id)), [batch[0]])
    assert.equal(await demo.getByRole('button', { name: 'Open' }).count(), 8)
  })
  await writeFixture(t, browser, 'preferences', { kind: 'partial-preferences', checks: evidence.finish() })
})
