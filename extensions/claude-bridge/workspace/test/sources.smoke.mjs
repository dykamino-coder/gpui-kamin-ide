import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

async function put(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const skill = (home, name, description) => put(path.join(home, `.claude/skills/${name}/SKILL.md`), `---\nname: ${name}\ndescription: ${description}\n---\nDo it.`)

/** What a person may have in Claude Code before the first start of this version. */
async function prepare({ home }) {
  const plugins = path.join(home, '.claude/plugins')
  const market = path.join(plugins, 'marketplaces/team-tools')
  await put(path.join(market, '.claude-plugin/marketplace.json'), { name: 'team-tools', plugins: [{ name: 'reviewer' }, { name: 'shared' }] })
  await put(path.join(plugins, 'known_marketplaces.json'), { 'team-tools': { source: { source: 'github', repo: 'example/team-tools' }, installLocation: market, autoUpdate: false } })
  const installed = {}
  for (const [name, manifest] of Object.entries({
    reviewer: { description: 'Reviews a change before it is committed and writes what it found', dependencies: ['shared'], hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } },
    shared: { description: 'What the other plugins use' },
  })) {
    const dir = path.join(plugins, 'cache/team-tools', name, '1.4.0')
    await put(path.join(dir, '.claude-plugin/plugin.json'), { name, version: '1.4.0', ...manifest })
    installed[`${name}@team-tools`] = [{ scope: 'user', installPath: dir, version: '1.4.0' }]
  }
  await put(path.join(plugins, 'installed_plugins.json'), { version: 2, plugins: installed })
  await put(path.join(home, '.claude/settings.json'), {
    enabledPlugins: { 'reviewer@team-tools': true, 'shared@team-tools': true },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node ~/.claude/hooks/guard.mjs --strict' }] }] },
  })
  await skill(home, 'changelog', 'Writes the changelog of a release')
  await skill(home, 'review', 'Reads a change and lists what may break in the places that use the changed code')
  await put(path.join(home, '.claude/commands/git/undo.md'), 'Undo the last commit')
  await put(path.join(home, '.claude/agents/tester.md'), '---\ndescription: Writes tests for the changed code\n---\n')
  await put(path.join(home, '.claude/CLAUDE.md'), 'Answer briefly.')
  await put(path.join(home, '.claude.json'), { mcpServers: { docs: { type: 'http', url: 'https://docs.example.invalid/mcp' } } })
}

/** A chat from before this version, so Bridge already worked with the things above. */
async function prepareUpdate({ root, home }) {
  await prepare({ home })
  await put(path.join(root, 'storage/open-claude-bridge-config.json'), {
    savedSessionsByToken: { earlier: [{ conversationId: '00000000-0000-4000-8000-000000000001', label: 'Earlier', cwd: root }] },
  })
}

/** The same person also has Codex. */
async function prepareCodex({ home }) {
  await prepare({ home })
  await put(path.join(home, '.codex/config.toml'), [
    'approval_policy = "on-request"', '[mcp_servers.tracker]', 'command = "node"', 'args = ["tracker.mjs"]', 'tool_timeout_sec = 20',
    '[[hooks.PreToolUse]]', 'matcher = "apply_patch"', 'hooks = [{ type = "command", command = "node ~/.codex/skills/guard/check.mjs" }]',
  ].join('\n'))
  await put(path.join(home, '.codex/AGENTS.md'), 'Answer in short lines.')
  await put(path.join(home, '.codex/agents/researcher.toml'), 'name = "researcher"\ndescription = "Finds where a thing is used"\ndeveloper_instructions = "Look twice."\nmodel = "gpt-6"\n')
  for (const [name, description] of [['guard', 'Refuses a change of generated files'], ['review', 'Another review, written for Codex']])
    await put(path.join(home, `.codex/skills/${name}/SKILL.md`), `---\nname: ${name}\ndescription: ${description}\n---\nDo it.`)
  await put(path.join(home, '.codex/skills/guard/check.mjs'), '')
}

const WIDTHS = { wide: { width: 1100, height: 820 }, narrow: { width: 360, height: 820 } }
async function shots(page, name) {
  const output = process.env.BRIDGE_BROWSER_SCREENSHOT && path.dirname(process.env.BRIDGE_BROWSER_SCREENSHOT)
  for (const [width, size] of Object.entries(WIDTHS)) {
    await page.setViewportSize(size)
    // The page around the list slides to its new width first.
    const fits = await page.waitForFunction(() => [...document.querySelectorAll('[data-source-item]')]
      .every(row => row.scrollWidth <= row.clientWidth + 1), null, { timeout: 3000 }).then(() => true, () => false)
    const bring = page.getByRole('button', { name: /^(Bring|Done)/ })
    const [button, frame] = [await bring.count() ? await bring.boundingBox() : null, page.viewportSize()]
    if (output) await page.screenshot({ path: path.join(output, `sources-${name}-${width}.png`) })
    assert.ok(!button || button.y + button.height <= frame.height, `${name}, ${width}: the main button is out of view`)
    assert.ok(fits, `${name}, ${width}: a row is wider than the list`)
  }
  await page.setViewportSize(WIDTHS.wide)
}

async function open(t, options) {
  const fixture = await previewFixture(t, options)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: WIDTHS.wide })
  page.setDefaultTimeout(8000)
  // A plugin with hooks that the person has not allowed yet asks for that.
  const review = page.getByRole('dialog', { name: /^Allow hooks/ })
  await page.addLocatorHandler(review, () => review.getByRole('button', { name: 'Not now' }).click())
  await fixture.openPage(page)
  const customize = async (panel) => {
    if (!await page.locator('.ws-settings-nav').isVisible()) await page.getByRole('button', { name: 'Customize', exact: true }).click()
    await page.locator(`#sidebar-${panel}-item`).click()
  }
  return { fixture, browser, page, customize, home: path.join(fixture.root, 'home') }
}

test('a person chooses what comes from Claude Code: at the first start, later in Settings, and on its own page', { timeout: 90_000 }, async t => {
  const evidence = fixtureEvidence('sources', {
    offer: {
      ids: ['api:getSources', 'invoke:sources:found', 'api:getSourceOffer', 'invoke:sources:offer', 'api:putOffSource', 'invoke:sources:put-off'],
      assertion: 'The first start asks with what was in use selected and names the idle hooks; put off, it is not asked again and Settings says how much is left',
    },
    take: {
      ids: ['api:takeFromSource', 'invoke:sources:take', 'api:onSourceProgress', 'event:sources:progress'],
      assertion: 'Only the chosen things are copied into the folder of Bridge, and the folder of Claude Code stays as it was',
    },
    list: {
      ids: ['api:listSource', 'invoke:sources:list'],
      assertion: 'The page lists more than two hundred things, shows a change and finds one by its words',
    },
    leave: {
      ids: ['api:leaveInSource', 'invoke:sources:leave'],
      assertion: 'A thing that could not be brought is named with its reason and is given up with one button',
    },
  })
  const { page, home, browser, customize } = await open(t, { prepare: prepareUpdate })
  const dialog = page.getByRole('dialog', { name: 'Bring your things from Claude Code' })
  const row = key => page.locator(`[data-source-item="${key}"]`)

  await evidence.prove('offer', async () => {
    await dialog.waitFor()
    assert.match(await dialog.getByRole('note').innerText(), /plugin reviewer: Stop[\s\S]*PreToolUse · Bash: node ~\/\.claude\/hooks\/guard\.mjs/)
    assert.match(await dialog.innerText(), /What it used until now is selected/)
    assert.equal(await dialog.locator('[data-source-item] input:not(:checked)').count(), 0)
    assert.match(await row('plugin/shared@team-tools').innerText(), /needed by reviewer/)
    await shots(page, 'first-start')
    await dialog.getByRole('button', { name: 'Not now' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(existsSync(path.join(home, '.kbridge/skills')), false)
    await page.reload()
    await customize('settings')
    await page.getByText('10 items from Claude Code are not in Bridge').waitFor()
    assert.equal(await dialog.isVisible(), false)
    await shots(page, 'put-off')
  })

  await evidence.prove('take', async () => {
    const before = await readFile(path.join(home, '.claude/settings.json'), 'utf8')
    await page.getByRole('button', { name: 'Choose…' }).click()
    await row('skill/review').getByRole('checkbox').uncheck()
    await dialog.getByRole('button', { name: 'Bring 9 items' }).click()
    await dialog.getByText('9 items brought into Bridge.').waitFor()
    await shots(page, 'brought')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await readdir(path.join(home, '.kbridge/skills')), ['changelog'])
    assert.equal(await readFile(path.join(home, '.kbridge/CLAUDE.md'), 'utf8'), 'Answer briefly.')
    assert.ok(existsSync(path.join(home, '.kbridge/plugins/cache/team-tools/reviewer/1.4.0/.claude-plugin/plugin.json')))
    assert.ok(JSON.parse(await readFile(path.join(home, '.kbridge/settings.json'), 'utf8')).hooks.PreToolUse)
    assert.equal(await readFile(path.join(home, '.claude/settings.json'), 'utf8'), before)
  })

  await evidence.prove('list', async () => {
    await customize('sources')
    await row('skill/review').waitFor()
    // Below the edge of the list a row has no innerText until it is painted.
    assert.match(await row('skill/changelog').textContent(), /In Bridge/)
    await shots(page, 'usual')
    await skill(home, 'changelog', 'Writes the changelog and the notes of a release')
    for (let i = 0; i < 220; i++) await skill(home, `skill-${i}`, `Does the thing number ${i} and says what came of it`)
    await page.getByRole('button', { name: 'Reload' }).click()
    await page.getByRole('tab', { name: 'New 221' }).waitFor()
    await shots(page, 'large')
    await page.getByRole('tab', { name: 'Changed 1' }).click()
    assert.equal(await page.locator('[data-source-item]').count(), 1)
    await page.getByRole('tab', { name: /^All/ }).click()
    await page.getByRole('searchbox').fill('number 137')
    assert.equal(await page.locator('[data-source-item]').count(), 1)
    await page.getByRole('searchbox').fill('')
  })

  await evidence.prove('leave', async () => {
    await put(path.join(home, '.claude/rules/style.md'), 'Short lines.')
    await put(path.join(home, '.kbridge/rules'), 'a file where the folder belongs')
    await page.getByRole('button', { name: 'Reload' }).click()
    await row('rule/style.md').getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Bring 1 item' }).click()
    const outcome = page.getByRole('status').filter({ hasText: '1 item not brought.' })
    await outcome.getByRole('button', { name: 'Retry' }).waitFor()
    assert.doesNotMatch(await outcome.innerText(), /rules/)
    await page.setViewportSize(WIDTHS.narrow)
    const [show, retry] = await Promise.all(['Show', 'Retry'].map(name => outcome.getByRole('button', { name }).boundingBox()))
    assert.ok(Math.abs(show.y - retry.y) < 4 && retry.x > show.x, 'the two buttons stand side by side on a narrow page')
    await page.setViewportSize(WIDTHS.wide)
    await page.getByRole('searchbox').fill('number 137')
    await row('rule/style.md').waitFor({ state: 'hidden' })
    await outcome.getByRole('button', { name: 'Show' }).click()
    // A row that was never in view has no text until the next frame paints it.
    await page.waitForFunction(() => document.querySelector('[data-source-item="rule/style.md"]').innerText.includes('EEXIST'))
    assert.match(await row('rule/style.md').innerText(), /Was not brought: ~\/\.kbridge\/rules is a file, a folder is needed\.\s+EEXIST/)
    assert.ok(await row('rule/style.md').evaluate(element => {
      const at = element.getBoundingClientRect(), list = element.closest('[data-source-list]').getBoundingClientRect()
      return at.top >= list.top && at.bottom <= list.bottom
    }), 'the row that failed is in view')
    await shots(page, 'failed')
    await page.getByRole('button', { name: "Don't bring" }).click()
    await page.getByRole('button', { name: "Don't bring" }).waitFor({ state: 'hidden' })
    assert.doesNotMatch(await row('rule/style.md').innerText(), /Was not brought/)
  })
  await writeFixture(t, browser, 'sources', { checks: evidence.finish() })
})

test('a first install says what is selected and names nothing as lost', { timeout: 30_000 }, async t => {
  const { page, home } = await open(t, { prepare })
  const dialog = page.getByRole('dialog', { name: 'Bring your things from Claude Code' })
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /What is turned on in Claude Code is selected/)
  assert.doesNotMatch(await dialog.innerText(), /no longer|until now|do not run/)
  assert.match(await dialog.getByRole('note').innerText(), /run in Bridge only after you bring them[\s\S]*PreToolUse · Bash/)
  await shots(page, 'first-install')
  await dialog.getByRole('button', { name: 'Not now' }).click()
  assert.equal(existsSync(path.join(home, '.kbridge/skills')), false)
})

test('a person with two programs is asked about each in its turn, and has a page for each', { timeout: 60_000 }, async t => {
  const { page, home, customize } = await open(t, { prepare: prepareCodex })
  const dialog = page.getByRole('dialog', { name: /^Bring your things from/ })
  await page.getByRole('dialog', { name: 'Bring your things from Claude Code' }).getByRole('button', { name: 'Bring 10 items' }).click()
  await dialog.getByRole('button', { name: 'Done' }).click()
  const codex = page.getByRole('dialog', { name: 'Bring your things from Codex' })
  await codex.waitFor()
  // The skill that came from Claude Code a moment ago is not replaced unasked.
  assert.equal(await page.locator('[data-source-item="skill/review"] input').isChecked(), false)
  await shots(page, 'codex-first-start')
  await codex.getByRole('button', { name: 'Not now' }).click()
  await customize('sources')
  await page.getByRole('tab', { name: 'Codex' }).click()
  await page.locator('[data-source-item="skill/guard"]').getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Bring 1 item' }).click()
  await page.getByText('1 item brought into Bridge.').waitFor()
  await page.getByText(/^Stays only in Codex: the permissions and the sandbox/).scrollIntoViewIfNeeded()
  await shots(page, 'codex-page')
  assert.ok(existsSync(path.join(home, '.kbridge/skills/guard/check.mjs')))
  assert.match(await readFile(path.join(home, '.kbridge/skills/review/SKILL.md'), 'utf8'), /what may break/)
})

test('nothing is asked where there is nothing to bring', { timeout: 30_000 }, async t => {
  const { page, customize } = await open(t, {})
  await customize('sources')
  await page.getByText('Nothing to bring.').waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  await shots(page, 'empty')
})
