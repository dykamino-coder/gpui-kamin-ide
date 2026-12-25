import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

async function seed({ root, home }) {
  async function put(file, data) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, typeof data === 'string' ? data : JSON.stringify(data))
  }
  const plugin = path.join(home, '.claude/plugins/cache/catalog')
  await put(path.join(plugin, '.claude-plugin/plugin.json'), { name: 'catalog' })
  await put(path.join(plugin, 'output-styles/brief.md'), '---\ndescription: Concise answers\n---\nKeep it short')
  await put(path.join(home, '.claude/plugins/installed_plugins.json'), {
    version: 2, plugins: { 'catalog@local': [{ installPath: plugin }] },
  })
  await put(path.join(home, '.claude/settings.json'), { enabledPlugins: { 'catalog@local': true } })
  await put(path.join(home, '.claude/commands/user.md'), 'User command')
  await put(path.join(root, '.claude/commands/check/diff.md'), 'Check changes')
  await put(path.join(root, '.claude/agents/checker.md'), '---\nmodel: sonnet\ntools: Read, Grep\n---\nReview changes')
}

test('shared catalog honours project and user ownership across pages', { timeout: 30000 }, async t => {
  const evidence = fixtureEvidence('catalog', {
    list: {
      ids: ['api:listSkills', 'invoke:skills:list', 'api:listAgents', 'invoke:agents:list',
        'api:listOutputStyles', 'invoke:output-styles:list'],
      assertion: 'Catalog exposes project agent metadata, installed style, nested command and read-only user command',
    },
    create: {
      ids: ['api:createSkill', 'invoke:skills:create', 'api:readSkill', 'invoke:skills:read'],
      assertion: 'A second page reads the new project skill immediately, including UTF-8 body and generated frontmatter',
    },
    remove: {
      ids: ['api:deleteSkill', 'invoke:skills:delete'],
      assertion: 'Removing the new skill and nested command invalidates the other page while preserving the user command',
    },
    foreign: {
      ids: ['api:setComponentEnabled', 'invoke:components:set-enabled', 'api:copyComponent', 'invoke:components:copy'],
      assertion: 'A command of Claude Code is turned off and copied without a change of its file, and the other page sees it',
    },
  })
  const fixture = await previewFixture(t, { prepare: seed })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  context.setDefaultTimeout(6000)
  const a = await context.newPage(), b = await context.newPage()
  await fixture.openPage(a)
  await fixture.openPage(b)
  const list = page => page.evaluate(() => window.kaminBridge.listSkills())
  const command = path.join(fixture.root, '.claude/commands/check/diff.md')
  await evidence.prove('list', async () => {
    const skills = await list(b)
    assert.ok(skills.some(s => s.path === command && s.name === 'check/diff' && s.canDelete))
    assert.ok(skills.some(s => s.source === 'user' && s.name === 'user' && s.canDelete === false))
    const agents = await a.evaluate(() => window.kaminBridge.listAgents())
    const agent = agents.find(row => row.name === 'checker' && row.source === 'project')
    assert.equal(agent?.model, 'sonnet')
    assert.deepEqual(agent.tools, ['Read', 'Grep'])
    const styles = await a.evaluate(() => window.kaminBridge.listOutputStyles())
    assert.ok(styles.some(s => s.name === 'brief' && s.description === 'Concise answers' && s.source === 'plugin:catalog'))
  })
  const file = path.join(fixture.root, '.claude/skills/review-code/SKILL.md')
  await evidence.prove('create', async () => {
    const created = await a.evaluate(() => window.kaminBridge.createSkill('Review Code', 'Проверь изменения'))
    assert.equal(created.path, file)
    assert.ok((await list(b)).some(s => s.path === file && s.name === 'review-code' && s.canDelete))
    const body = await b.evaluate(file => window.kaminBridge.readSkill(file), file)
    assert.equal(body, await readFile(file, 'utf8'))
    assert.match(body, /^---\nname: review-code\n/)
    assert.ok(body.endsWith('Проверь изменения'))
  })
  await evidence.prove('remove', async () => {
    for (const target of [file, command]) {
      await b.evaluate(file => window.kaminBridge.deleteSkill(file), target)
      await assert.rejects(readFile(target), { code: 'ENOENT' })
      const skills = await list(a)
      assert.ok(skills.every(row => row.path !== target))
      assert.ok(skills.some(row => row.name === 'user'))
    }
    assert.equal(await a.evaluate(file => window.kaminBridge.readSkill(file), file), null)
  })
  await evidence.prove('foreign', async () => {
    const user = async () => (await list(b)).filter(row => row.name === 'user').map(row => [row.from, row.enabled !== false])
    const file = (await list(a)).find(row => row.name === 'user').path
    await a.evaluate(file => window.kaminBridge.setComponentEnabled(file, false), file)
    assert.deepEqual(await user(), [['claude', false]])
    await a.evaluate(file => window.kaminBridge.copyComponent(file), file)
    assert.deepEqual(await user(), [['bridge', true]])
    assert.equal(await readFile(file, 'utf8'), 'User command')
  })
  await writeFixture(t, browser, 'catalog', { checks: evidence.finish() })
})
