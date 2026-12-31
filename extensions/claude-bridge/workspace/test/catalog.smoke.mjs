import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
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
  const plugin = path.join(home, '.kbridge/plugins/cache/catalog')
  await put(path.join(plugin, '.claude-plugin/plugin.json'), { name: 'catalog' })
  await put(path.join(plugin, 'skills/lettering/SKILL.md'), 'Lettering')
  await put(path.join(plugin, 'skills/lettering/icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/><text x="3" y="30" font-size="28">Hi</text></svg>')
  await put(path.join(plugin, 'output-styles/brief.md'), '---\ndescription: Concise answers\n---\nKeep it short')
  await put(path.join(home, '.kbridge/plugins/installed_plugins.json'), {
    version: 2, plugins: { 'catalog@local': [{ installPath: plugin }] },
  })
  await put(path.join(home, '.kbridge/settings.json'), { enabledPlugins: { 'catalog@local': true } })
  await put(path.join(home, '.kbridge/commands/user.md'), 'User command')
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
    const wordmark = skills.find(s => s.source === 'plugin:catalog' && s.name === 'lettering')
    assert.ok(wordmark?.iconKey)
    const url = await b.evaluate(key => window.kaminBridge.getCatalogIcon(key), wordmark.iconKey)
    const pixels = await b.evaluate(async src => {
      const img = new Image()
      img.src = src
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 40
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, 40, 40)
      const { data } = ctx.getImageData(0, 0, 40, 40)
      let dark = 0, red = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 255) continue
        if (data[i] < 32) dark++
        if (data[i] > 224) red++
      }
      return { dark, red }
    }, url)
    assert.ok(pixels.dark > 20 && pixels.red > 800, 'Black lettering survives on the red square')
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
      const trash = path.join(fixture.root, 'home/.local/share/Trash')
      const original = target === file ? path.dirname(file) : command
      const infos = await readdir(path.join(trash, 'info'))
      const receipts = await Promise.all(infos.map(name => readFile(path.join(trash, 'info', name), 'utf8')))
      const receipt = infos[receipts.findIndex(text => text.includes('Path=' + original + '\n'))]
      assert.ok(receipt)
      const saved = path.join(trash, 'files', path.basename(receipt, '.trashinfo'))
      assert.ok((await readFile(target === file ? path.join(saved, 'SKILL.md') : saved)).length)
      const skills = await list(a)
      assert.ok(skills.every(row => row.path !== target))
      assert.ok(skills.some(row => row.name === 'user'))
    }
    assert.equal(await a.evaluate(file => window.kaminBridge.readSkill(file), file), null)
  })
  await writeFixture(t, browser, 'catalog', { checks: evidence.finish() })
})
