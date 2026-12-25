import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const output = process.env.BRIDGE_BROWSER_SCREENSHOT && path.dirname(process.env.BRIDGE_BROWSER_SCREENSHOT)

async function put(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value))
}

/** Four installed plugins, two of them turned off. */
async function prepare({ home }) {
  const root = path.join(home, '.kbridge/plugins')
  const installed = {}
  const enabledPlugins = {}
  for (const [name, enabled, description] of [
    ['changelog', false, 'Writes the changelog of a release'],
    ['code-review', true, 'Reads a change and lists what may break in the places that use the changed code'],
    ['deploy-notes', false, 'Collects the notes for a deployment'],
    ['test-writer', true, 'Writes tests for the changed code'],
  ]) {
    const id = `${name}@team-tools`
    const dir = path.join(root, 'cache/team-tools', name, '1.4.0')
    await put(path.join(dir, '.claude-plugin/plugin.json'), { name, version: '1.4.0', description })
    installed[id] = [{ scope: 'user', installPath: dir, version: '1.4.0' }]
    enabledPlugins[id] = enabled
  }
  await put(path.join(root, 'known_marketplaces.json'), { 'team-tools': {
    source: { source: 'git', url: 'https://oauth2:synthetic-token@git.example.test/platform/assistants/team-tools.git' },
    installLocation: path.join(root, 'marketplaces/team-tools'), lastUpdated: '2026-01-01T00:00:00.000Z',
  } })
  await put(path.join(root, 'installed_plugins.json'), { version: 2, plugins: installed })
  await put(path.join(home, '.kbridge/settings.json'), { enabledPlugins })
}

test('the chosen tab looks the same on every page and in a question', { timeout: 60_000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true, prepare })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, colorScheme: 'dark' })
  page.setDefaultTimeout(8000)
  await fixture.openPage(page)

  /** Both themes, from the attribute every colour of the page depends on. */
  const shots = async name => {
    if (!output) return
    const own = await page.evaluate(() => document.documentElement.dataset.theme)
    for (const theme of ['dark', 'light']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: path.join(output, `tabs-${name}-${theme}.png`) })
    }
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, own)
  }
  const customize = async panel => {
    if (!await page.locator('.ws-settings-nav').isVisible()) await page.getByRole('button', { name: 'Customize', exact: true }).click()
    await page.locator(`#sidebar-${panel}-item`).click()
  }

  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const { conversationId } = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  await fixture.waitForPeer(conversationId)
  fixture.tool('AskUserQuestion', { questions: [
    { header: 'Storage', question: 'Where should the results be kept?', options: ['In a file', 'In a database'] },
    { header: 'Format', question: 'Which format should the report have?', options: ['Text', 'Table'] },
    { header: 'Schedule', question: 'How often should it run?' },
  ] }, conversationId).catch(() => {}) // Nobody answers: the fixture ends first.
  const question = name => page.getByRole('button', { name, exact: true })
  await question('Format').waitFor()
  await page.getByText('In a file', { exact: true }).first().click()
  await question('Format').click()
  await page.mouse.move(700, 100)
  await shots('question')

  for (const [panel, label] of [['plugins', 'Plugin views'], ['hooks', 'Hook views'], ['stats', 'Statistics views']]) {
    await customize(panel)
    await page.getByRole('group', { name: label }).waitFor()
    if (panel === 'plugins') await page.getByText('Test Writer').waitFor()
    await page.mouse.move(700, 800)
    await shots(panel)
  }

  await customize('plugins')
  const views = page.getByRole('group', { name: 'Plugin views' }).getByRole('button')
  await views.first().waitFor()
  await page.getByText('Test Writer').waitFor()
  await views.first().focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  assert.equal(await views.first().innerText(), 'Installed')
  assert.notEqual(await views.first().evaluate(button => getComputedStyle(button).outlineStyle), 'none', 'the keyboard focus is visible')
  await shots('focus')
  assert.ok(await page.getByText('Test writer', { exact: true }).evaluate(title => {
    let list = title
    while (getComputedStyle(list).display !== 'grid') list = list.parentElement
    return list.scrollWidth <= list.clientWidth
  }), 'the cards fit the page')

  const address = page.getByRole('button', { name: 'Copy marketplace address: https://git.example.test/platform/assistants/team-tools.git' })
  assert.equal(await address.count(), 4)
  assert.equal(await page.getByRole('button', { name: /^Copy plugin folder: .*code-review/ }).count(), 1)
  assert.ok(!(await page.content()).includes('synthetic-token'), 'the token stays out of the page')
  for (const width of [1600, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await address.first().scrollIntoViewIfNeeded()
    await page.mouse.move(5, 895)
    await shots(`cards-${width}`)
  }
  await page.setViewportSize({ width: 1100, height: 820 })

  const cards = await page.getByText(/^(Changelog|Code review|Deploy notes|Test writer)$/).allInnerTexts()
  assert.deepEqual(cards, ['Code review', 'Test writer', 'Changelog', 'Deploy notes'], 'the plugins turned off come last')
})
