import './linux-browser-only.mjs'
import { checkCompactControls } from './compact-controls.mjs'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'
import { WorkspaceAuth, startWorkspaceServer, createAppAssetHandler, withWorkspaceShell } from '../dist/index.js'

// One transcript, the shipped IDE chat.html and the production browser bundle.
// Native host palette/postMessage are emulated; this is not Windows CEF evidence.
test('IDE chat and browser share assistant surfaces, gutters and telemetry-spanning tool bursts', { timeout: 60000 }, async t => {
  const model = 'gpt-6.3-astra', displayName = 'GPT-6.3 Astra'
  const tab = { id: 'parity-tab', status: 'connected', sessionTitle: 'Parity fixture', cwd: '/workspace', model, engine: 'codex' }
  let previous = null, order = 0
  const entry = (type, fields = {}) => {
    const row = { type, uuid: `parity-${++order}`, parentUuid: previous, _ord: order,
      timestamp: new Date(Date.parse('2026-11-09T20:00:00Z') + order * 1000).toISOString(), ...fields }
    previous = row.uuid
    return row
  }
  const tool = name => entry('assistant', { message: { id: `message-${order}`, role: 'assistant',
    content: [{ type: 'tool_use', id: `tool-${name}`, name, input: {} }] } })
  const result = name => entry('user', { message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: `tool-${name}`, content: 'ok' }] } })
  const rows = [entry('user', { message: { role: 'user', content: 'Read, write and verify the workspace.' } }),
    entry('assistant', { message: { id: 'opening-message', role: 'assistant',
      content: [{ type: 'text', text: 'I will inspect the workspace and verify the result.' }] } }),
    tool('ToolSearch'), result('ToolSearch'),
    ...['atis-latch', 'tools-used', 'api-request-shape', 'api-request-blob', 'api-request'].map(type => entry(type)),
    tool('Bash'), result('Bash'), entry('future-cli-telemetry'),
    tool('Read'), result('Read'),
    entry('user', { isMeta: true, engine: 'antigravity', message: { role: 'user',
      content: [{ type: 'text', text: '<SYSTEM_MESSAGE>internal reminder</SYSTEM_MESSAGE>' }] } }),
    entry('assistant', { message: { id: 'final-message', role: 'assistant',
      content: [{ type: 'text', text: 'Verified the file in `/workspace`. All three tools completed.' }] } })]
  const replies = {
    'session:menu': { ok: true, pinned: false, hasFolder: true },
    'save-dropped-file': '/fixture/drop proof.txt', 'select-folder': 'C:\\Projects\\Native folder',
    'get-version': 'fixture', 'get-config': { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' },
    'tab:list': [tab], 'tab:list-snapshot': { revision: 1, tabs: [tab] }, 'tab:get-active': tab.id, 'tabs:restore-state': [], 'session:get-saved': [],
    'workspace:draft:get': { revision: 0, manifest: 'empty', value: { text: '', attachments: [] } },
    'layout:get': {}, 'skills:list': [], 'vscode:is-available': false, 'mcp:status': [],
    'get-editor-selection': null, 'bridge:server-version': null, 'get-machine-id': 'parity-fixture',
    'hooks:list-pending-plugin-approvals': [], 'base-prompt:get': '', 'notifications:get': {},
    'view:start': { layout: { engineModelNames: { codex: [{ id: model, model, displayName }] } }, config: { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }, tabs: [tab], persisted: [], activeTabId: tab.id },
    'bridge:server-fetch': { ok: false, status: 404, data: null },
  }
  const replay = { kind: 'event', channel: 'jsonl-entries', args: [tab.id, rows] }
  const assets = fileURLToPath(new URL('../../webview/dist/browser/', import.meta.url))
  // The draft cannot be read until the test lets it: the page tries again by itself.
  let refusesDraft = true
  function reply(channel, [, revision, value] = []) {
    if (channel === 'workspace:draft:update') return { accepted: true, state: { revision: revision + 1, manifest: 'empty', value } }
    if (channel === 'workspace:draft:get' && refusesDraft) return null
    return replies[channel] ?? null
  }
  const server = await startWorkspaceServer({ port: 0,
    auth: new WorkspaceAuth('parity-fixture-token', async () => ({ id: 'parity' })),
    backend: withWorkspaceShell({ attach(view) { return {
      async receive(frame) {
        if (frame.kind === 'invoke') await view.postMessage({ kind: 'invoke-reply', id: frame.id,
          generation: frame.generation, ok: true, result: reply(frame.channel, frame.args) })
        if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') {
          setTimeout(() => { void view.postMessage(replay) }, 100)
        }
      }, dispose() {},
    } } }), serveApp: await createAppAssetHandler(assets),
  })
  t.after(() => server.close())
  const native = await serveShippedPage()
  t.after(() => new Promise(resolve => native.close(resolve)))
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, colorScheme: 'dark' })
  await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort())
  const web = await context.newPage()
  await web.goto(server.origin)
  await web.locator('#workspace-token').fill('parity-fixture-token')
  await web.getByRole('button', { name: 'Sign in', exact: true }).click()
  const webPanel = web.locator('.ws-panel-content').filter({ has: web.locator('#content-area') })
  await webPanel.waitFor()
  const panelSize = await webPanel.evaluate(element => ({ width: element.clientWidth, height: element.clientHeight }))
  const ide = await context.newPage()
  await ide.setViewportSize(panelSize)
  await ide.addInitScript(({ replies, replay }) => {
    let state
    window.refusesDraft = true
    function reply(channel, [, revision, value] = []) {
      if (channel === 'workspace:draft:update') return { accepted: true, state: { revision: revision + 1, manifest: 'empty', value } }
      if (channel === 'workspace:draft:get' && window.refusesDraft) return null
      return replies[channel] ?? null
    }
    window.acquireVsCodeApi = () => ({ getState: () => state, setState: next => { state = next },
      postMessage(frame) {
        if (frame.channel === 'save-dropped-file') (window.dropCalls ??= []).push(frame.args.slice(0, 2))
        if (frame.kind === 'invoke') queueMicrotask(() => window.postMessage({ kind: 'invoke-reply',
          id: frame.id, generation: frame.generation, ok: true, result: reply(frame.channel, frame.args) }, '*'))
        if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') {
          setTimeout(() => window.postMessage(replay, '*'), 100)
        }
      } })
    document.addEventListener('DOMContentLoaded', () => document.body.classList.add('vscode-dark'))
  }, { replies, replay })
  await ide.goto(`http://127.0.0.1:${native.address().port}`)
  // A legacy theme injection must leave the shared KBridge sheet neutral.
  await ide.addStyleTag({ content: `:root { --vscode-editor-background:#313240; --vscode-editorWidget-background:#262533;
    --vscode-input-background:#3d3f51; --vscode-font-size:13px; --vscode-foreground:#cfd4e2;
    --vscode-descriptionForeground:#838aa0; --vscode-disabledForeground:#60667b; --vscode-focusBorder:#89b4fa;
    --vscode-list-hoverBackground:rgba(61,63,81,0.5); }
    html,body { background-color:var(--vscode-editor-background); color:var(--vscode-foreground); }` })
  const measurements = []
  for (const [name, page] of [['ide-chat-html', ide], ['browser-shell', web]]) {
    await page.locator('#input-controls .perm-trigger').getByText(displayName, { exact: true }).waitFor({ timeout: 3000 })
    const steps = page.locator('.turn-steps-summary')
    await steps.waitFor()
    assert.match(await steps.innerText(), /^\d+ steps? · worked /)
    await steps.click()
    await page.waitForFunction(() => document.querySelectorAll('.tool-group-title').length === 1 &&
      document.querySelector('.tool-group-title').textContent.includes('3 tool calls'))
    await page.locator('.chat-panel').getByText('All three tools completed.', { exact: false }).waitFor()
    assert.deepEqual(await page.locator('.tool-group-chip').allTextContents(), ['ToolSearch ×1', 'Bash ×1', 'Read ×1'])
    const warning = page.locator('[data-workspace-draft="unsaved"]')
    const retry = warning.getByRole('button', { name: 'Try now' })
    await retry.waitFor()
    const checkWarning = async () => {
      const button = await retry.evaluate(el => {
        const style = getComputedStyle(el)
        return { background: style.backgroundColor, radius: parseFloat(style.borderRadius) }
      })
      assert.notEqual(button.background, 'rgba(0, 0, 0, 0)')
      assert.ok(button.radius > 0)
      assert.ok(await warning.evaluate(el => el.scrollWidth <= el.clientWidth))
      if (page === ide) {
        const input = await page.locator('.input-wrapper').boundingBox()
        const row = await warning.boundingBox()
        assert.ok(Math.abs(input.x - row.x) < 1 && Math.abs(input.width - row.width) < 1)
        const down = page.getByRole('button', { name: 'Scroll down', exact: true })
        if (await down.isVisible()) {
          const pill = await down.boundingBox()
          assert.ok(row.y + row.height <= pill.y)
        }
      }
    }
    await checkWarning()
    if (page === ide) {
      if (process.env.BRIDGEWEB_ACC_CONTAINER) await page.screenshot({ path: '/reports/draft-warning.png' })
      for (const width of [320, 360, 480, 600]) {
        await page.setViewportSize({ width, height: panelSize.height })
        await page.waitForFunction(() => {
          const field = document.querySelector('#prompt-input')
          return field.clientWidth > 450 || !field.placeholder.includes('Shift+Enter')
        })
        await checkWarning()
        const layout = await page.evaluate(() => {
          const fits = el => el.scrollWidth <= el.clientWidth + 1
          const summary = getComputedStyle(document.querySelector('.tool-group-header'))
          const chips = [...document.querySelectorAll('.tool-group-chip')]
          const controls = [...document.querySelectorAll('#input-controls .perm-trigger')]
          const field = document.querySelector('#prompt-input')
          return {
            inset: [summary.paddingLeft, summary.paddingRight].every(value => parseFloat(value) >= 8)
              && parseFloat(summary.height) >= 32,
            chips: chips.length === 3 && chips.every(fits) && fits(document.querySelector('.tool-group-chips')),
            hint: field.scrollHeight <= field.clientHeight + 1,
            controls: controls.length === 2 && fits(controls[1].querySelector('span')) && Math.abs(controls[0].getBoundingClientRect().top -
              controls[1].getBoundingClientRect().top) < 2 && fits(document.querySelector('#input-controls')),
          }
        })
        assert.deepEqual(layout, { inset: true, chips: true, hint: true, controls: true }, 'Compact composer at ' + width)
        if (process.env.BRIDGEWEB_ACC_CONTAINER) await page.screenshot({ path: '/reports/draft-' + width + '.png' })
      }
      await checkCompactControls(page, tab.id)
      const title = page.locator('.session-title')
      await title.click()
      const actions = page.locator('.session-actions')
      await actions.getByRole('button', { name: 'Open in' }).click({ timeout: 3000 })
      await actions.getByText('File Explorer', { exact: true }).waitFor({ timeout: 2000 })
      assert.equal(await page.locator('.header-btn-group button').count(), 1)
      assert.ok(await actions.evaluate(el => el.scrollWidth <= el.clientWidth && getComputedStyle(el.querySelector('kbd')).whiteSpace === 'nowrap'))
      await page.waitForFunction(() => document.querySelector('#prompt-input').placeholder === 'Message…', null, { timeout: 2000 })
      await page.setViewportSize({ width: 360, height: 600 })
      if (process.env.BRIDGEWEB_ACC_CONTAINER) await page.screenshot({ path: '/reports/session-menu.png' })
      await page.keyboard.press('Escape')
      await actions.getByText('File Explorer', { exact: true }).waitFor({ state: 'hidden', timeout: 2000 })
      await page.keyboard.press('Escape')
      await actions.waitFor({ state: 'hidden', timeout: 2000 })
      await page.locator('#prompt-input:focus').waitFor({ timeout: 2000 })
      await title.focus()
      await title.press('Enter')
      await actions.waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.session-title:focus').waitFor({ timeout: 2000 })
      await page.setViewportSize(panelSize)
    }
    await retry.focus()
    if (page === ide) await page.evaluate(() => { window.refusesDraft = false })
    else refusesDraft = false
    await page.keyboard.press('Enter')
    await warning.waitFor({ state: 'hidden' })
    const composer = page.locator('#prompt-input')
    await composer.fill('draft <aside>')
    assert.equal(await composer.inputValue(), 'draft <aside>', name + ' before history')
    await composer.press('ArrowUp')
    assert.equal(await composer.inputValue(), 'Read, write and verify the workspace.')
    await composer.press('ArrowDown')
    assert.equal(await composer.inputValue(), 'draft <aside>', name + ' after history')
    await composer.fill('')
    // Compare identical pointer states after expansion and hover transitions.
    const header = page.locator('.tool-group-header')
    async function toolBackground(hovered) {
      if (hovered) await header.hover()
      else await page.mouse.move(0, 0)
      return header.evaluate(async (element, expectedHover) => {
        if (element.matches(':hover') !== expectedHover) throw new Error('Unexpected tool header hover state')
        await Promise.all(element.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished))
        return getComputedStyle(element).backgroundColor
      }, hovered)
    }
    const resting = await toolBackground(false)
    const metrics = await page.evaluate(() => {
      const css = selector => {
        const element = document.querySelector(selector), style = getComputedStyle(element)
        return { background: style.backgroundColor, padding: style.padding, margin: style.margin }
      }
      const assistant = document.querySelector('.asst-merge-container')
      const identity = assistant.querySelector('.entry-role-label')
      let surface = document.querySelector('#content-area').parentElement
      while (surface && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement
      return { assistant: css('.asst-merge-container'), header: css('.jsonl-entry-assistant .entry-header'),
        composer: css('.input-bar'), user: css('.jsonl-entry-user'), tool: css('.tool-group-header'),
        gutter: identity.getBoundingClientRect().left - assistant.getBoundingClientRect().left,
        panel: getComputedStyle(document.querySelector('#content-area').parentElement).backgroundColor,
        effectivePanel: getComputedStyle(surface).backgroundColor }
    })
    assert.equal(metrics.assistant.background, 'rgba(0, 0, 0, 0)')
    assert.equal(metrics.composer.background, 'rgba(0, 0, 0, 0)')
    assert.equal(metrics.panel, 'rgb(12, 12, 14)')
    // --chat-gutter: the author icon's column left of the text.
    assert.equal(metrics.gutter, 38)
    assert.equal(metrics.tool.background, resting)
    metrics.toolHover = await toolBackground(true)
    assert.notEqual(metrics.toolHover, resting)
    measurements.push({ name, metrics })
    // Opening the steps reveals their calls. The very first click must
    // collapse the group, and a second click restores every original result.
    assert.equal(await header.getAttribute('aria-expanded'), 'true')
    await header.click()
    await page.locator('.tool-group-header[aria-expanded="false"]').waitFor({ timeout: 3000 })
    assert.equal(await page.locator('.tool-group-body').count(), 0)
    await header.click()
    await page.locator('.tool-group-header[aria-expanded="true"]').waitFor({ timeout: 3000 })
    assert.deepEqual(await page.locator('.tool-group-body .tool-name').allTextContents(), ['ToolSearch', 'Bash', 'Read'])
    assert.equal(await page.locator('.tool-group-body .tool-result-inline').count(), 3)
    await header.click()
    await page.locator('.tool-group-header[aria-expanded="false"]').waitFor({ timeout: 3000 })
    await toolBackground(false)
    assert.equal(await page.locator('[data-workspace-draft="unsaved"], [data-workspace-draft="conflict"]').count(), 0)
    if (process.env.BRIDGEWEB_ACC_CONTAINER) {
      const panel = name === 'browser-shell' ? webPanel : page.locator('#root')
      await panel.screenshot({ path: `/reports/${name}.png` })
    }
  }
  await ide.getByRole('button', { name: 'Attach files or folder' }).click()
  await ide.getByRole('menuitem', { name: 'Folder', exact: true }).click()
  await ide.locator('.attachment-item[data-tooltip="Native folder"] .fa-folder').waitFor({ timeout: 3000 })
  const folder = await mkdtemp(join(tmpdir(), 'composer-drop-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = join(folder, 'drop proof.txt'), bytes = Buffer.from('drag proof\0✓')
  await writeFile(file, bytes)
  const cdp = await context.newCDPSession(ide)
  const box = await ide.locator('#prompt-input').boundingBox()
  const data = { items: [], files: [file], dragOperationsMask: 1 }
  const drag = type => cdp.send('Input.dispatchDragEvent', { type, x: box.x + 5, y: box.y + 5, data })
  for (const type of ['dragEnter', 'dragOver']) await drag(type)
  const overlay = ide.getByText('Drop files or folders to attach', { exact: true })
  await overlay.waitFor({ timeout: 3000 })
  await drag('drop')
  await overlay.waitFor({ state: 'hidden', timeout: 3000 })
  await ide.locator('.attachment-item').filter({ hasText: 'drop proof.txt' }).waitFor({ timeout: 3000 })
  assert.deepEqual(await ide.evaluate(() => window.dropCalls), [[bytes.toString('base64'), 'drop proof.txt']])
  await cdp.detach()
  assert.deepEqual(measurements[1].metrics, measurements[0].metrics)
  if (process.env.BRIDGEWEB_ACC_CONTAINER) await writeFile('/reports/chat-computed-styles.json', JSON.stringify(measurements, null, 2))
})
