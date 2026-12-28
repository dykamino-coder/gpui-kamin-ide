// Actual shared client handlers with zero pages; synthetic upstream, no model.
import './linux-browser-only.mjs'
import { homeEnvironment } from '../../packages/test-support/home-env.mjs'
import { writeFixture } from '../acceptance/fixture-evidence.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { coreToolEvidence } from '../acceptance/core-tool-evidence.mjs'
import { webFetchFixture } from './fixtures/web-fetch.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('shared core tools execute and retain results with every browser page closed', { timeout: 90000 }, async t => {
  const web = await webFetchFixture(t)
  const fixture = await previewFixture(t, { conversations: true, httpProxy: web.proxy })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  await context.route('**/*', route => new URL(route.request().url()).origin === fixture.origin
    ? route.continue() : route.abort())
  async function open() {
    const page = await context.newPage()
    await fixture.openPage(page)
    return page
  }
  let page = await open()
  await page.evaluate(async cwd => {
    const bridge = window.kaminBridge
    await bridge.createTab({ ...await bridge.getConfig(), cwd })
  }, fixture.root)
  let tab
  const deadline = Date.now() + 20000
  while (!(tab = (await page.evaluate(() => window.kaminBridge.listTabs()))[0])?.conversationId) {
    assert.ok(Date.now() < deadline, 'Shared session identity timed out')
    await sleep(50)
  }
  await page.close()
  assert.equal(context.pages().length, 0)
  const evidence = coreToolEvidence()
  const target = path.join(fixture.root, 'core.txt')
  const unrelated = path.join(fixture.root, 'excluded.md')
  await writeFile(unrelated, 'unrelated text\n')
  const tool = async (name, input) => {
    assert.equal(context.pages().length, 0, 'Behavioral assertions must execute without a page')
    const response = await fixture.tool(name, input)
    const text = response.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n')
    assert.doesNotMatch(text, /^Error:/, 'Shared handler must not return an error disguised as text')
    return text
  }
  await evidence.prove('Write', async () => {
    await tool('Write', { file_path: target, content: 'before\nuntouched\n' })
    assert.equal(await readFile(target, 'utf8'), 'before\nuntouched\n')
  })
  await evidence.prove('Edit', async () => {
    await tool('Edit', { file_path: target, old_string: 'before', new_string: 'core-edited-marker' })
    assert.equal(await readFile(target, 'utf8'), 'core-edited-marker\nuntouched\n')
    const file = path.join(fixture.root, 'edits.md')
    await writeFile(file, 'left | right')
    await Promise.all(['left', 'right'].map(word =>
      tool('Edit', { file_path: file, old_string: word, new_string: word.toUpperCase() + '!' })))
    assert.equal(await readFile(file, 'utf8'), 'LEFT! | RIGHT!')
  })
  await evidence.prove('ListWorkspaceSkills', async () => {
    async function seed(root, description, extra = '') {
      const dir = path.join(root, '.claude', 'skills', 'sample')
      await mkdir(dir, { recursive: true })
      const file = path.join(dir, 'SKILL.md')
      await writeFile(file, '---\nname: sample\ndescription: ' + description + '\n' + extra + '---\nprivate-skill-body')
      return file
    }
    await seed(path.join(fixture.root, 'home'), 'user fallback')
    const file = await seed(fixture.root, 'project description')
    const catalog = JSON.parse(await tool('ListWorkspaceSkills', {}))
    assert.deepEqual(catalog, { incomplete: false, skills: [
      { name: 'sample', description: 'project description', source: 'project', file_path: file },
    ] })
    assert.match(await tool('Read', { file_path: file }), /private-skill-body/)
    await seed(fixture.root, 'disabled', 'disable-model-invocation: true\n')
    assert.deepEqual(JSON.parse(await tool('ListWorkspaceSkills', {})), { skills: [], incomplete: false })
  })
  await evidence.prove('Read', async () => {
    const seeded = path.join(fixture.root, 'seeded.txt')
    await writeFile(seeded, 'independently-seeded-marker\n')
    assert.match(await tool('Read', { file_path: seeded }), /independently-seeded-marker/)
    const image = path.join(fixture.root, 'pixel.PNG')
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    await writeFile(image, Buffer.from(data, 'base64'))
    const response = await fixture.tool('Read', { file_path: image })
    assert.deepEqual(response.result.content, [{ type: 'image', mimeType: 'image/png', data }])
  })
  await evidence.prove('Glob', async () => {
    const found = await tool('Glob', { path: fixture.root, pattern: '*.txt' })
    assert.ok(found.includes(target))
    assert.ok(!found.includes(unrelated))
  })
  await evidence.prove('Grep', async () => {
    const found = await tool('Grep', { path: fixture.root, pattern: 'core-edited-marker', glob: '*.txt', output_mode: 'content' })
    assert.match(found, /core\.txt:\s*1:core-edited-marker/)
    assert.doesNotMatch(found, /unrelated text|independently-seeded-marker/)
  })
  await evidence.prove('WebFetch', async () => {
    const page = await tool('WebFetch', { url: web.origin + '/start', allow_http: true, prompt: 'Extract article' })
    assert.match(page, /Prompt: Extract article/)
    assert.match(page, /Чтение/)
    assert.match(page, /Тест \*\*Bridge\*\*/)
    assert.doesNotMatch(page, /discard-menu|discard-script/)
    const blocked = await fixture.callTool('WebFetch', { url: web.origin + '/blocked', allow_http: true })
    assert.equal(blocked.result.isError, true)
    assert.match(blocked.result.content[0].text, /blocked address \(localhost\)/)
    assert.deepEqual(web.requests, ['/start', '/article', '/blocked'].map(s => web.origin + s))
  })
  await evidence.prove('PowerShell', async () => {
    const result = await tool('PowerShell', {
      command: "Write-Output 'вывод 🟢'; [Console]::Error.WriteLine('ошибка 🔵'); Set-Content -LiteralPath 'ответ.txt' -Value 'ответ 🟠' -Encoding utf8NoBOM -NoNewline",
      timeout: 10000,
    })
    assert.match(result, /вывод 🟢/)
    assert.match(result, /ошибка 🔵/)
    assert.equal(await readFile(path.join(fixture.root, 'ответ.txt'), 'utf8'), 'ответ 🟠')
  })
  await evidence.prove('Bash', async () => {
    const result = await tool('Bash', { command: `printf core-stdout; printf core-stderr >&2; printf shell-file > '${fixture.root}/shell.txt'`, timeout: 1000 })
    assert.match(result, /core-stdout/)
    assert.match(result, /core-stderr/)
    assert.equal(await readFile(path.join(fixture.root, 'shell.txt'), 'utf8'), 'shell-file')
  })
  const started = await tool('Bash', { command: 'printf bg-stdout; printf bg-stderr >&2; exec sleep 120', run_in_background: true })
  const match = started.match(/bash_id: (\d+), pid: (\d+)/)
  assert.ok(match, 'Background shell must identify its own process')
  const bashId = Number(match[1]), pid = Number(match[2])
  await evidence.prove('BashOutput', async () => {
    let output = ''
    const deadline = Date.now() + 10000
    while (!output.includes('bg-stdout') || !output.includes('bg-stderr')) {
      output += await tool('BashOutput', { bash_id: bashId })
      assert.ok(Date.now() < deadline, 'Background output timed out')
      await sleep(25)
    }
    assert.match(output, /Status: running/)
    const consumed = await tool('BashOutput', { bash_id: bashId })
    assert.doesNotMatch(consumed, /bg-stdout|bg-stderr/)
    assert.match(consumed, /no new output/)
  })
  await evidence.prove('KillShell', async () => {
    assert.match(await tool('KillShell', { bash_id: bashId }), /Killed background shell/)
    const deadline = Date.now() + 10000
    for (;;) {
      try { process.kill(pid, 0) }
      catch (error) { assert.equal(error.code, 'ESRCH'); break }
      assert.ok(Date.now() < deadline, 'Own background process did not exit')
      await sleep(25)
    }
    assert.match(await tool('BashOutput', { bash_id: bashId }), /Status: exited/)
  })
  await evidence.prove('NotebookEdit', async () => {
    const notebook = path.join(fixture.root, 'core.ipynb')
    await writeFile(notebook, JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
      { id: 'original', cell_type: 'code', source: ['before'], metadata: {}, outputs: [], execution_count: null },
    ] }))
    const cells = async () => JSON.parse(await readFile(notebook, 'utf8')).cells
    const replace = { notebook_path: notebook, cell_id: 'original', new_source: 'after\nsecond', edit_mode: 'replace' }
    const unread = await fixture.callTool('NotebookEdit', replace)
    assert.equal(unread.result.isError, true, 'A notebook nobody has read is not changed')
    assert.equal((await cells())[0].source.join(''), 'before')
    await tool('Read', { file_path: notebook })
    await tool('NotebookEdit', replace)
    assert.equal((await cells())[0].source.join(''), 'after\nsecond')
    await tool('NotebookEdit', { notebook_path: notebook, cell_number: 1, cell_type: 'markdown', new_source: 'inserted', edit_mode: 'insert' })
    assert.deepEqual((await cells()).map(cell => cell.cell_type), ['code', 'markdown'])
    assert.equal((await cells())[1].source.join(''), 'inserted')
    await tool('NotebookEdit', { notebook_path: notebook, cell_number: 1, new_source: '', edit_mode: 'delete' })
    assert.equal((await cells()).length, 1)
    assert.equal((await cells())[0].id, 'original')
    assert.equal((await cells())[0].source.join(''), 'after\nsecond')
  })
  const todos = [{ content: 'zero-page-todo', status: 'in_progress', activeForm: 'Checking tools' }]
  await evidence.prove('TodoWrite', async () => {
    assert.match(await tool('TodoWrite', { todos }), /Todo list updated \(1 item\):\n1\. \[in_progress\] zero-page-todo/)
  })
  await evidence.prove('TodoList', async () => {
    assert.deepEqual(JSON.parse(await tool('TodoList', {})), todos)
    await tool('TodoWrite', { todos: [] })
    assert.equal(await tool('TodoList', {}), 'No todos.')
  })
  // The temporary workspace owns this repository and every ref in it.
  const git = (cwd, ...args) => execFileSync('git', args, {
    cwd, timeout: 5000, encoding: 'utf8', env: { PATH: process.env.PATH, ...homeEnvironment(path.join(fixture.root, 'home')), GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
  const root = fixture.root
  const linked = path.join(root, '.claude', 'worktrees', 'fixture')
  await evidence.prove('EnterWorktree', async () => {
    git(root, 'init', '-q', '-b', 'main')
    assert.equal(git(root, 'rev-parse', '--show-toplevel'), root)
    git(root, 'add', '--', 'core.txt')
    git(root, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture')
    const result = await tool('EnterWorktree', { name: 'fixture' })
    assert.ok(result.includes('Created worktree at: ' + linked + '\n'))
    assert.equal(git(linked, 'branch', '--show-current'), 'worktree/fixture')
    assert.equal(git(linked, 'rev-parse', 'HEAD'), git(root, 'rev-parse', 'HEAD'))
    await writeFile(target, 'independent edit')
    assert.equal(await readFile(path.join(linked, 'core.txt'), 'utf8'), 'core-edited-marker\nuntouched\n')
  })
  await evidence.prove('ExitWorktree', async () => {
    assert.equal(await tool('ExitWorktree', { path: linked }), 'Removed worktree: ' + linked)
    await assert.rejects(stat(linked), { code: 'ENOENT' })
    assert.equal(git(root, 'worktree', 'list', '--porcelain').split('\n').filter(s => s.startsWith('worktree ')).length, 1)
    assert.equal(git(root, 'rev-parse', 'refs/heads/worktree/fixture'), git(root, 'rev-parse', 'HEAD'))
    assert.equal(await readFile(target, 'utf8'), 'independent edit')
    await writeFile(target, 'core-edited-marker\nuntouched\n')
  })
  page = await open()
  assert.equal((await page.evaluate(() => window.kaminBridge.listTabs()))[0].id, tab.id)
  const base64 = await page.evaluate(file => window.kaminBridge.readFileAsBase64(file), target)
  assert.equal(base64.ok, true)
  assert.equal(Buffer.from(base64.base64, 'base64').toString(), 'core-edited-marker\nuntouched\n')
  assert.equal(fixture.receivedFrames().filter(frame => ['session:create', 'session:resume'].includes(frame.type)).length, 1)
  await writeFixture(t, browser, 'core-tool', { kind: 'partial-core-tool-execution', checks: evidence.finish() })
})
