import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'

const engines = [
  { id: 'claude', name: 'Claude', icon: 'fa-gem' },
  { id: 'codex', name: 'ChatGPT', icon: 'fa-robot' },
  { id: 'antigravity', name: 'Antigravity', icon: 'fa-rocket' },
]
const models = {
  claude: ['claude-opus-5-6', 'Opus 5.6'],
  codex: ['gpt-6.3-astra', 'GPT-6.3-Astra'],
  antigravity: ['gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen'],
}
test('model selector during delayed lists', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(4000)
  const evidence = fixtureEvidence('model-labels', {
    legacy: {
      ids: ['api:getTabModel', 'invoke:get-tab-model', 'api:requestCodexModels', 'send:codex:models',
        'api:onCodexModels', 'event:codex-models'],
      assertion: 'A legacy list request returns the catalog on the right tab and replay preserves the confirmed model.',
    },
    account: {
      ids: ['api:onCodexAuth', 'event:codex-auth'],
      assertion: 'Live account changes reach the selected tab and override earlier sign-in preferences in the menu.',
    },
    main: {
      ids: ['api:setDefaultEngine', 'send:agent:set-default-engine'],
      assertion: 'Changing the default to Antigravity leaves the active chat on Astra.',
    },
    pick: {
      ids: ['api:changeModel', 'send:change-model', 'api:changeEffort', 'send:change-effort'],
      assertion: 'Selecting Astra then Medium sends one model and effort command in order and retains the confirmed label after catalog narrowing',
    },
    cold: {
      ids: ['api:onAgentPreferences', 'event:agent-preferences', 'api:requestEngineModels', 'send:engine:models',
        'api:onSessionRestarted', 'event:session-restarted'],
      assertion: 'Engine registry triggers one pending request per engine. Session changes show recognized labels before any reply.',
    },
    warm: {
      ids: ['api:onEngineModels', 'event:engine-models', 'api:getLayout', 'invoke:layout:get', 'api:setLayout', 'send:layout:set'],
      assertion: 'Driver labels supersede built-ins, persist in layout and survive workspace restart before catalogs arrive.',
    },
  })
  await fixture.openPage(page)
  await page.evaluate(() => {
    const api = window.kaminBridge
    window.events = { sessions: [], catalogs: [] }
    api.onAgentPreferences((_, data) => { window.events.registry = data.engines?.map(e => e.id) })
    api.onSessionRestarted((_, data) => window.events.sessions.push(data.model))
    api.onEngineModels((_, data) => window.events.catalogs.push(data.models[0]?.displayName))
  })
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const id = '00000000-0000-4000-8000-000000000001'
  await fixture.wait(f => f.type === 'session:create')
  const send = frame => fixture.send(id, frame)
  const trigger = page.locator('#input-controls .perm-trigger').last()
  const label = trigger.locator('span:not(.perm-trigger-secondary)').first()
  const show = engine => send({ type: 'session:started', sessionId: id, engine, model: models[engine][0] })
  const requests = () => fixture.receivedFrames().filter(f => f.type === 'engine:models')
  const expectLabel = async expected => {
    await page.waitForFunction(text => document.querySelectorAll('#input-controls .perm-trigger')[1]
      ?.querySelector('span')?.textContent === text, expected)
    assert.equal(await label.textContent(), expected)
  }
  const toggle = async () => {
    await trigger.click()
    await page.locator('[data-menu-row="codex"]').waitFor()
    await page.keyboard.press('Escape')
  }
  await evidence.prove('cold', async () => {
    send({ type: 'agent:preferences', engines, defaultEngine: 'codex' })
    for (const info of engines) await fixture.wait(f => f.type === 'engine:models' && f.engine === info.id)
    assert.deepEqual(await page.evaluate(() => window.events.registry), Object.keys(models))
    const viewport = page.viewportSize()
    const dock = page.locator('.ws-dock')
    const wide = await dock.evaluate(el => el.className)
    await page.setViewportSize({ width: 282, height: 980 })
    await page.locator('.ws-compact').waitFor()
    const panel = page.locator('.ws-panel-content:visible')
    const select = name => page.getByRole('button', { name, exact: true }).click()
    for (const [button, title] of [['Show Agents', 'Agents'], ['Show KBridge Console', 'KBridge Console'], ['Show KBridge Chat', 'KBridge Chat']]) {
      await select(button)
      assert.equal(await panel.getAttribute('aria-label'), title)
      assert.equal(await panel.evaluate(el => el.clientWidth), 282)
    }
    await select('Sessions and projects')
    await page.locator('.ws-sidebar-frame').waitFor()
    await select('Toggle sessions sidebar')
    await trigger.waitFor()
    for (const family of ['Opus', 'Sonnet']) {
      const model = 'claude-' + family.toLowerCase() + '-5-5'
      send({ type: 'session:started', sessionId: id, engine: 'claude', model })
      await expectLabel(family)
      await trigger.click()
      await page.locator('[data-menu-row="claude"]').click()
      const menu = page.locator('.perm-menu.visible')
      await menu.getByText(family + ' 5.6', { exact: true }).waitFor()
      assert.doesNotMatch(await menu.innerText(), /(?:Opus|Sonnet) 5\.5/)
      await page.keyboard.press('Escape')
      if (await menu.isVisible()) await page.keyboard.press('Escape')
    }
    for (const [engine, [, name]] of Object.entries(models)) {
      show(engine)
      await expectLabel(name)
      const clipped = await page.locator('#input-controls .perm-trigger > span:first-of-type')
        .evaluateAll(labels => labels.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.innerText))
      assert.deepEqual(clipped, [], 'narrow composer on ' + engine)
    }
    await page.setViewportSize(viewport)
    await page.locator('.ws-compact').waitFor({ state: 'detached' })
    assert.equal(await dock.evaluate(el => el.className), wide)
    await page.locator('.ws-sidebar-frame').waitFor()
    assert.deepEqual(await page.evaluate(() => window.events.sessions.slice(-3)), Object.values(models).map(([id]) => id))
    await toggle()
    assert.deepEqual(requests().map(f => f.engine), Object.keys(models))
  })
  await evidence.prove('warm', async () => {
    for (const [engine, [model, displayName]] of Object.entries(models)) {
      send({ type: 'engine:models', engine, models: [{ id: model, model, displayName: displayName + ' Beta', isDefault: true, reasoningEfforts: [] }] })
    }
    await expectLabel('Gemini 4 Hydrogen Beta')
    const names = Object.values(models).map(([, name]) => name + ' Beta')
    assert.deepEqual(await page.evaluate(() => window.events.catalogs), names)
    const saved = await page.evaluate(async () => (await window.kaminBridge.getLayout()).engineModelNames)
    assert.deepEqual(Object.keys(models).map(engine => saved[engine][0].displayName), names)
    assert.equal(requests().length, 3)
    await toggle()
    await fixture.wait(f => f.type === 'engine:models' && f.preferences === true)
    send({ type: 'engine:models', engine: 'antigravity', models: [{ id: 'other', model: 'other', displayName: 'Other' }] })
    await page.waitForFunction(() => window.events.catalogs.at(-1) === 'Other')
    await expectLabel('Gemini 4 Hydrogen Beta')
  })
  const openRow = async row => {
    await trigger.click()
    const button = page.locator('[data-menu-row="' + row + '"]')
    await button.hover()
    if (await button.getAttribute('aria-expanded') !== 'true') await button.press('ArrowRight')
    await page.getByRole('menuitemradio').first().waitFor()
  }
  await evidence.prove('pick', async () => {
    // A resumed chat can report an alias, with the old version only in the driver label.
    send({ type: 'session:started', sessionId: id, engine: 'claude', model: 'opus' })
    send({ type: 'engine:models', engine: 'claude', models: [
      { id: 'opus', model: 'opus', displayName: 'Claude Opus 5.5 (High)' },
      { id: 'sonnet', model: 'sonnet', displayName: 'Sonnet 5.5' },
      { id: models.claude[0], model: models.claude[0], displayName: models.claude[1] },
    ] })
    await expectLabel('Opus')
    await openRow('claude')
    assert.deepEqual(await page.locator('[role=menuitemradio]:visible .perm-option-name').allTextContents(), ['Opus 5.6'])
    await page.keyboard.press('Escape')
    if (await page.locator('.perm-menu.visible').isVisible()) await page.keyboard.press('Escape')
    const sol = 'gpt-6.2-sol', astra = models.codex[0]
    const entry = (model, displayName) => ({ id: model, model, displayName, isDefault: model === sol,
      defaultReasoningEffort: 'high', reasoningEfforts: ['medium', 'high'] })
    send({ type: 'session:started', sessionId: id, engine: 'codex', model: sol, effort: 'high' })
    send({ type: 'engine:models', engine: 'codex', models: [entry(astra, 'Astra Beta'), entry(sol, 'Sol Beta')] })
    await expectLabel('Sol Beta')
    await openRow('codex')
    const items = page.locator('[role=menuitemradio]:visible .perm-option-name')
    assert.deepEqual(await items.allTextContents(), ['Sol Beta', 'Astra Beta'])
    await items.filter({ hasText: 'Astra Beta' }).click()
    const pick = await fixture.wait(f => f.type === 'session:change-model')
    assert.equal(pick.model, astra)
    const confirm = effort => send({ type: 'session:model-changed', sessionId: id, model: astra, effort, inPlace: true })
    confirm('high')
    await expectLabel('Astra Beta')
    await openRow('effort-level')
    await page.getByRole('menuitemradio').filter({ hasText: 'Medium' }).click()
    assert.equal((await fixture.wait(f => f.type === 'session:change-effort')).effort, 'medium')
    confirm('medium')
    // The narrow composer keeps the effort in the tooltip. Widen it to see both labels.
    await page.locator('#input-controls .perm-trigger[title$="Astra Beta · Medium"]').waitFor()
    const viewport = page.viewportSize()
    await page.setViewportSize({ width: 1920, height: viewport.height })
    await trigger.locator('.perm-trigger-secondary').filter({ hasText: 'Medium' }).waitFor()
    await page.setViewportSize(viewport)
    send({ type: 'engine:models', engine: 'codex', models: [entry(sol, 'Sol refreshed')] })
    await page.waitForFunction(() => window.events.catalogs.at(-1) === 'Sol refreshed')
    await expectLabel('Astra Beta')
    assert.deepEqual(fixture.receivedFrames().filter(f => /^session:change-(model|effort)$/.test(f.type))
      .map(f => f.model ?? f.effort), [astra, 'medium'])
  })
  const tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0].id)
  const model = () => page.evaluate(id => window.kaminBridge.getTabModel(id), tab)
  await evidence.prove('legacy', async () => {
    assert.equal(await model(), models.codex[0])
    await page.evaluate(id => {
      const api = window.kaminBridge
      api.onCodexModels((tab, data) => { window.events.legacy = [tab, data.models[0]?.displayName] })
      api.onCodexAuth((tab, data) => { window.events.auth = [tab, data.loggedIn, data.error?.message] })
      api.requestCodexModels(id)
    }, tab)
    await fixture.wait(f => f.type === 'codex:models')
    send({ type: 'jsonl:entries', replay: true, entries: [
      { type: 'assistant', engine: 'codex', model: 'old', message: { model: 'old', content: [] } },
    ] })
    const astra = models.codex[0]
    send({ type: 'codex:models', models: [{ id: astra, model: astra, displayName: 'Astra Beta' }], account: { loggedIn: true } })
    await page.waitForFunction(() => window.events.legacy)
    assert.deepEqual(await page.evaluate(() => window.events.legacy), [tab, 'Astra Beta'])
    assert.equal(await model(), astra)
    await expectLabel('Astra Beta')
  })
  await evidence.prove('account', async () => {
    const auth = Object.fromEntries(engines.map(e => [e.id, { loggedIn: true, reason: null }]))
    send({ type: 'agent:preferences', engines, defaultEngine: 'codex', auth })
    const reason = 'Sign in again'
    send({ type: 'codex:auth', sessionId: id, loggedIn: false, error: { message: reason } })
    await trigger.click()
    const warning = page.locator('[data-menu-row="codex"]').filter({ hasText: 'Signed out' })
    await warning.waitFor()
    assert.deepEqual(await page.evaluate(() => window.events.auth), [tab, false, reason])
    send({ type: 'codex:auth', sessionId: id, loggedIn: true })
    await warning.waitFor({ state: 'detached' })
    await page.locator('[data-menu-row="codex"]').waitFor()
    assert.deepEqual(await page.evaluate(() => window.events.auth.slice(0, 2)), [tab, true])
    await page.keyboard.press('Escape')
  })
  await evidence.prove('main', async () => {
    await openRow('main-agent')
    const option = page.getByRole('menuitemradio').filter({ hasText: 'Antigravity' })
    await option.click()
    assert.equal((await fixture.wait(f => f.type === 'agent:set-default-engine')).engine, 'antigravity')
    send({ type: 'agent:preferences', engines, defaultEngine: 'antigravity' })
    await openRow('main-agent')
    assert.equal(await option.getAttribute('aria-checked'), 'true')
    await page.keyboard.press('Escape')
    assert.equal(await model(), models.codex[0])
    await expectLabel('Astra Beta')
    await fixture.restart()
    await fixture.openPage(page)
    await expectLabel('Astra Beta')
    const restored = await page.evaluate(async () => (await window.kaminBridge.getLayout()).engineModelNames)
    assert.equal(restored.antigravity.find(m => m.model === models.antigravity[0]).displayName, 'Gemini 4 Hydrogen Beta')
  })
  await writeFixture(t, browser, 'model-labels', { kind: 'partial-model-label-execution', checks: evidence.finish() })
})
