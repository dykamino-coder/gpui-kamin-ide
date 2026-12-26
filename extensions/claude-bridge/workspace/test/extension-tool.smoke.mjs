// An agent asks for a plugin: the person sees the card on the page, and only
// their answer decides whether anything is installed.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const LONG = 'node ${CLAUDE_PLUGIN_ROOT}/scripts/' + 'a-long-name-without-a-space-'.repeat(6) + '.js --api-key k-secret'

async function prepare({ root, home }) {
  const put = async (file, value) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const market = path.join(root, 'market')
  const lint = path.join(market, 'plugins/lint')
  await put(path.join(home, '.kbridge/plugins/known_marketplaces.json'), { shop: { installLocation: market, source: { source: 'directory', path: market } } })
  await put(path.join(market, '.claude-plugin/marketplace.json'), { name: 'shop', plugins: ['lint', 'base'].map(name => ({ name, source: './plugins/' + name })) })
  await put(path.join(market, 'plugins/base/.claude-plugin/plugin.json'), { name: 'base', version: '3.0.0' })
  await put(path.join(lint, '.claude-plugin/plugin.json'), {
    name: 'lint', version: '1.2.0', description: 'Finds mistakes in the files of a project before they are committed.', dependencies: ['base'],
    hooks: Object.fromEntries(['Stop', 'PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'UserPromptSubmit'].map(event => [event, [{ hooks: [{ type: 'command', command: LONG }] }]])),
    mcpServers: { docs: { command: 'npx', args: ['-y', 'docs-server'] } },
  })
  await put(path.join(lint, 'skills/check/SKILL.md'), '---\ndescription: Checks\n---\n')
}

test('an extension that an agent asks for waits for the person and shows what it runs', { timeout: 45000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true, prepare })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await page.setViewportSize({ width: 1000, height: 800 })
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(page, 6000)
  await fixture.waitForPeer(tab.conversationId)
  // Nothing else is asked about in this chat.
  await page.evaluate(({ id, conversationId }) => window.kaminBridge.changePermissionMode(id, 'bypassPermissions', conversationId, true), tab)

  const installed = path.join(fixture.root, 'home/.kbridge/plugins/installed_plugins.json')
  const card = page.getByRole('group', { name: 'Install plugin lint', exact: true })
  const ask = () => fixture.callTool('ManageBridgeExtension', { action: 'install', source: 'lint@shop' })
  const text = ({ result }) => result.content[0].text
  const shot = async name => { if (process.env.EXTENSION_CARD_SHOTS) await page.screenshot({ path: path.join(process.env.EXTENSION_CARD_SHOTS, `${name}.png`) }) }

  const denied = ask()
  await card.waitFor()
  assert.equal(await card.getByRole('button', { name: 'Always' }).count(), 0)
  assert.match(await card.innerText(), /It runs on your computer: 7/)
  assert.match(await card.innerText(), /Also installs or turns on base@shop 3\.0\.0/)
  assert.doesNotMatch(await card.innerText(), /k-secret|docs-server/)
  for (const width of [390, 1000]) {
    await page.setViewportSize({ width, height: 800 })
    await shot(`closed-${width}`)
    await card.getByRole('button', { name: 'Show all 7' }).click()
    assert.match(await card.innerText(), /npx -y docs-server/)
    const [body, second] = await Promise.all([card.locator('.widget-body').boundingBox(), card.locator('li').nth(1).boundingBox()])
    assert.ok(second.y > body.y && second.y + 40 < body.y + body.height, `The second command is in sight at ${width}px`)
    await shot(`open-${width}`)
    // Nothing is cut off at the side, and both answers stay in sight.
    const fits = await card.evaluate(element => [element, ...element.querySelectorAll('*')]
      .filter(one => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== 'inline').map(one => one.className || one.tagName))
    assert.deepEqual(fits, [], `At ${width}px`)
    for (const name of ['Install', 'Deny']) {
      const box = await card.getByRole('button', { name, exact: true }).boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 800, `${name} is in sight at ${width}px`)
    }
    await card.getByRole('button', { name: 'Show the first' }).click()
  }
  await card.getByRole('button', { name: 'Deny', exact: true }).click()
  assert.match(text(await denied), /Nothing was changed/)
  await card.waitFor({ state: 'detached' })
  await assert.rejects(access(installed), { code: 'ENOENT' })

  const allowed = ask()
  await card.getByRole('button', { name: 'Install', exact: true }).click()
  assert.match(text(await allowed), /Installed plugin\/lint@shop\./)
  assert.deepEqual(Object.keys(JSON.parse(await readFile(installed, 'utf8')).plugins).sort(), ['base@shop', 'lint@shop'])
})
