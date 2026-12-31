import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'
import { WorkspaceAuth, startWorkspaceServer, createAppAssetHandler, withWorkspaceShell } from '../dist/index.js'

// Synthetic prose only. Both production bundles run in Linux Chromium; the
// IDE postMessage boundary is emulated, not a Windows CEF acceptance claim.
test('long assistant prose stays complete and readable across streaming and canonical replay', { timeout: 60000 }, async t => {
  const tab = { id: 'scroll-tab', status: 'connected', sessionTitle: 'Scroll fixture', cwd: '/workspace' }
  const user = { type: 'user', uuid: 'scroll-user', _ord: 1,
    message: { role: 'user', content: 'Generate a detailed verification report.' } }
  const markers = ['OPENING_SENTINEL', 'PROJECT_SENTINEL', 'SERVER_SENTINEL']
  const blocks = [{ type: 'thinking', thinking: 'Inspect then verify.' },
    ...markers.map((marker, section) => ({ type: 'text', text: `${marker}\n\n` +
      Array.from({ length: 12 }, (_, n) => `- Section ${section}, check ${n}: ${'Verified the persistent workspace. '.repeat(3)}`).join('\n') }))]
  const canonical = blocks.map((block, i) => ({ type: 'assistant', uuid: `scroll-canonical-${i}`,
    parentUuid: i ? `scroll-canonical-${i - 1}` : user.uuid, _ord: i + 2,
    message: { id: 'scroll-message', role: 'assistant', content: [block] } }))
  const replay = { kind: 'event', channel: 'jsonl-entries', args: [tab.id, [user]] }
  const replies = {
    'get-version': 'fixture', 'get-config': { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' },
    'tab:list': [tab], 'tab:list-snapshot': { revision: 1, tabs: [tab] }, 'tab:get-active': tab.id, 'tabs:restore-state': [], 'session:get-saved': [],
    'layout:get': {}, 'skills:list': [], 'vscode:is-available': false, 'mcp:status': [],
    'get-editor-selection': null, 'bridge:server-version': null, 'get-machine-id': 'scroll-fixture',
    'hooks:list-pending-plugin-approvals': [], 'base-prompt:get': '', 'notifications:get': {},
    'view:start': { config: { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }, tabs: [tab], persisted: [], activeTabId: tab.id },
  }
  let webView
  const server = await startWorkspaceServer({ port: 0,
    auth: new WorkspaceAuth('scroll-fixture-token', async () => ({ id: 'scroll' })),
    backend: withWorkspaceShell({ attach(view) { webView = view; return {
      async receive(frame) {
        if (frame.kind === 'invoke') await view.postMessage({ kind: 'invoke-reply', id: frame.id,
          generation: frame.generation, ok: true, result: replies[frame.channel] ?? null })
        if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') {
          setTimeout(() => { void view.postMessage(replay) }, 100)
        }
      }, dispose() {},
    } } }), serveApp: await createAppAssetHandler(fileURLToPath(new URL('../../webview/dist/browser/', import.meta.url))),
  })
  t.after(() => server.close())
  const native = await serveShippedPage()
  t.after(() => new Promise(resolve => native.close(resolve)))
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  for (const name of ['ide-chat-html', 'browser-shell']) await t.test(name, async () => {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } })
    try {
      await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
        ? route.continue() : route.abort())
      const page = await context.newPage()
      if (name === 'ide-chat-html') {
        await page.addInitScript(({ replies, replay }) => {
          window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage(frame) {
            if (frame.kind === 'invoke') queueMicrotask(() => window.postMessage({ kind: 'invoke-reply',
              id: frame.id, generation: frame.generation, ok: true, result: replies[frame.channel] ?? null }, '*'))
            if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') {
              setTimeout(() => window.postMessage(replay, '*'), 100)
            }
          } })
        }, { replies, replay })
        await page.goto(`http://127.0.0.1:${native.address().port}`)
      } else {
        await page.goto(server.origin)
        await page.locator('#workspace-token').fill('scroll-fixture-token')
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      }
      await page.waitForFunction(() => window.__jsonlEntries?.['scroll-tab']?.length > 0)
      const emit = async (channel, value) => {
        const frame = { kind: 'event', channel, args: [tab.id, value] }
        if (name === 'browser-shell') await webView.postMessage(frame)
        else await page.evaluate(frame => window.postMessage(frame, '*'), frame)
      }
      const snapshot = content => ({ type: 'assistant', uuid: 'stream-scroll', __streaming: true,
        __streamingActiveBlock: content.length - 1, message: { id: 'scroll-message', role: 'assistant', content } })
      // A paragraph being written wraps like a finished one, whatever its length
      // and wherever its deltas meet.
      await emit('streaming-entry', snapshot([{ type: 'text', text: '' }]))
      for (let i = 0; i < 40; i++) await emit('streaming-delta', { msgId: 'scroll-message', blockIdx: 0, kind: 'text', appendText: `Delta ${i} of one long para` + 'graph goes on. ' })
      const written = page.locator('.block-text', { hasText: 'Delta 39' })
      await written.waitFor()
      assert.deepEqual(await written.evaluate(el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]), [0, 0], 'a paragraph being written has no scrollbars')
      for (let i = 1; i < blocks.length; i++) {
        await emit('streaming-entry', snapshot([...blocks.slice(0, i), { type: 'text', text: '' }]))
        for (let offset = 0; offset < blocks[i].text.length; offset += 200) {
          await emit('streaming-delta', { msgId: 'scroll-message', blockIdx: i, kind: 'text', appendText: blocks[i].text.slice(offset, offset + 200) })
        }
        await page.waitForFunction(marker => document.querySelector('#content-area').innerText.includes(marker), markers[i - 1])
      }
      await emit('streaming-entry', { ...snapshot(blocks), __streaming: false })
      for (const row of canonical) await emit('jsonl-entries', [row])
      // A delayed proxy flush must not replace canonical prose with a partial
      // snapshot. Replaying the same UUIDs afterwards cannot repair that loss.
      await emit('streaming-entry', snapshot([blocks.at(-1)]))
      await emit('streaming-delta', { msgId: 'scroll-message', blockIdx: 0, kind: 'text', appendText: ' LATE_PROXY_SENTINEL' })
      // Duplicate replay must neither drop nor double any canonical block.
      await emit('jsonl-entries', canonical)
      await page.waitForFunction(expected => {
        const entry = window.__jsonlEntries?.['scroll-tab']?.find(e => e.message?.id === 'scroll-message')
        return entry?.__streaming === undefined && JSON.stringify(entry.message.content) === JSON.stringify(expected)
      }, blocks)
      // Prose stays outside the steps. Opening the steps also opens their thoughts.
      const prose = page.locator('.jsonl-entry-assistant > .block-text')
      const steps = page.locator('.turn-steps-summary')
      const thinking = page.locator('.turn-steps-body .block-thinking')
      assert.equal(await thinking.count(), 0, 'collapsed steps hide thinking')
      assert.equal(await prose.count(), 3, 'collapsed steps keep every prose block visible')
      await steps.click()
      await thinking.scrollIntoViewIfNeeded()
      await page.waitForFunction(
        text => document.querySelector('.turn-steps-body .block-thinking .block-text')?.innerText === text,
        blocks[0].thinking,
      )
      assert.equal(await thinking.locator('.fa-brain').count(), 1)
      assert.equal(await thinking.locator('.block-text').isVisible(), true, 'opening steps reveals thinking without another click')
      assert.equal(await thinking.locator('.block-text').innerText(), blocks[0].thinking)
      await thinking.locator('summary').click()
      assert.equal(await thinking.locator('.block-text').isVisible(), false, 'individual thoughts can still be folded')
      await steps.click()
      assert.equal(await prose.count(), 3, 'folding steps keeps prose visible')
      // Offscreen entries use content-visibility:auto, so the whole feed's
      // innerText deliberately excludes prose that has not been laid out.
      // Read each paragraph in view rather than requiring all pages at once.
      // Release bottom-follow with real reader input first: toggling the
      // thoughts schedules a bottom snap, which can otherwise race a test's
      // programmatic scroll. Target the opening paragraph, not a multi-screen
      // prose block whose centre need not contain its opening marker.
      await page.locator('.chat-panel').hover()
      await page.mouse.wheel(0, -450)
      for (let i = 0; i < markers.length; i++) {
        await prose.nth(i).locator('p').first().scrollIntoViewIfNeeded()
        await page.waitForFunction(({ index, marker }) =>
          document.querySelectorAll('.jsonl-entry-assistant > .block-text')[index]?.innerText.includes(marker),
        { index: i, marker: markers[i] })
      }
      const texts = await prose.allTextContents()
      assert.equal(texts.length, 3)
      for (const marker of markers) assert.equal(texts.join('\n').split(marker).length - 1, 1)
      for (let i = 0; i < texts.length; i++) {
        for (const line of blocks[i + 1].text.split('\n').filter(Boolean)) {
          assert(texts[i].includes(line.replace(/^- /, '').trimEnd()), 'every prose line reaches the DOM')
        }
      }
      // A characterData mutation while already at bottom requests two no-op
      // snaps. Browsers emit no scroll event for writing an unchanged offset.
      await page.waitForTimeout(250)
      await page.evaluate(() => window.__scrollChatToBottom())
      const mutate = () => page.evaluate(() => {
        const text = document.querySelector('.jsonl-entry-assistant > .block-text').firstChild
        text.textContent += ' '
      })
      await mutate()
      await page.waitForTimeout(150)
      const metrics = () => page.locator('.chat-panel').evaluate(el => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }))
      const bottom = await metrics()
      assert(bottom.max > 450, 'long answer exceeds the chat viewport')
      await page.locator('.chat-panel').hover()
      await page.mouse.wheel(0, -450)
      await page.waitForTimeout(150)
      const reading = await metrics()
      assert(reading.top < bottom.top - 200, 'first wheel reaches earlier prose')
      await mutate()
      await page.waitForTimeout(150)
      const after = await metrics()
      t.diagnostic(JSON.stringify({ host: name, bottom, reading, after }))
      assert(Math.abs(after.top - reading.top) < 2, `reader must stay at ${reading.top}, reached ${after.top}`)
      // The opening must be accessible, not just present outside the viewport.
      await page.mouse.wheel(0, -10000)
      await page.waitForTimeout(150)
      const opening = await prose.first().locator('p').first().boundingBox()
      const panel = await page.locator('.chat-panel').boundingBox()
      assert(opening.y >= panel.y && opening.y + opening.height <= panel.y + panel.height,
        `opening paragraph ${JSON.stringify(opening)} must be inside chat ${JSON.stringify(panel)}`)
      await checkGrowingReply(page, emit)
      // No final snapshot or saved row follows either interruption.
      for (const [id, text] of [['stop', 'Please see [ref](https://example.org/path'], ['escape', '`']]) {
        await emit('session:activity', { hookDriven: true, isWorking: true, promptReady: false })
        await emit('streaming-entry', { type: 'assistant', uuid: 'stream-' + id, __streaming: true,
          __streamingActiveBlock: 0, message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
        const tail = page.locator('.assistant-message .block-text').last()
        await page.waitForFunction(() => document.querySelector('.assistant-message .streaming-text'))
        assert.equal(await tail.innerText(), id === 'stop' ? 'Please see ref' : '')
        if (id === 'stop') await page.getByRole('button', { name: 'Stop', exact: true }).click()
        else await page.locator('#prompt-input').press('Escape')
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.equal(await tail.innerText(), text)
      }
    } finally { await context.close() }
  })
})

// Measure layout itself. A scroll correction cannot hide a disappearing line.
async function checkGrowingReply(page, emit) {
  await page.evaluate(() => window.__scrollChatToBottom())
  const text = text => ({ type: 'text', text })
  const first = text('Check geometry')
  const id = 'geometry'
  const block = page.locator('.assistant-message').filter({ hasText: 'Check geometry' })
  const draw = async (content, live = true) => {
    await emit('streaming-entry', { type: 'assistant', uuid: 'stream-' + id, __streaming: live,
      __streamingActiveBlock: content.length - 1, message: { id, role: 'assistant', content } })
    await page.waitForFunction(({ count, live, tail }) => {
      const row = window.__jsonlEntries?.['scroll-tab']?.find(e => e.message?.id === 'geometry')
      return row?.__streaming === live && row.message.content.length === count && row.message.content.at(-1).text === tail
    }, { count: content.length, live, tail: content.at(-1).text })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  await draw([first])
  await block.waitFor()
  const height = () => block.evaluate(el => el.getBoundingClientRect().height)
  const before = await height()
  await draw([first, text('')])
  assert.equal(await height(), before, 'an empty block does not add waiting lines')
  const fence = '```'
  const url = 'https://example.org/' + 'abc/'.repeat(55) + 'source.txt'
  for (const parts of [
    ['> ' + fence + 'js\n> example\n', '> ', '`', '`', '`'],
    [fence + '`js\nexample\n', '`', '`', '`', '`'],
    ['1. First\n2. Second\n\n', '-', '-', '-'],
    ['Please see [my source](', url, ') for details.', '\n'],
  ]) {
    let last = 0, source = ''
    for (const part of parts) {
      source += part
      await draw([first, text(source)])
      const current = await block.evaluate(el => el.parentElement.parentElement.offsetHeight)
      assert(current >= last, 'an unfinished delimiter must not give back space on ' + JSON.stringify(part))
      last = current
    }
  }
  const reply = [first, text(['One', '', 'Two', '', fence + 'js', 'let n = 1', fence].join('\n'))]
  await draw(reply)
  const code = page.locator('.assistant-message').filter({ hasText: 'let n = 1' }).last()
  await code.waitFor()
  const box = () => code.evaluate(el => [el.offsetHeight, el.querySelector('pre').offsetTop])
  const live = await box()
  await draw(reply, false)
  assert.deepEqual(await box(), live, 'paragraphs and code keep their spacing at message_stop')
  await emit('jsonl-entries', [{ type: 'assistant', uuid: 'saved-' + id, _ord: 10,
    message: { id, role: 'assistant', content: reply } }])
  await page.waitForFunction(() => window.__jsonlEntries?.['scroll-tab']?.some(e => e.uuid === 'saved-geometry'))
  assert.deepEqual(await box(), live, 'the time and copy row already had its place')
}
