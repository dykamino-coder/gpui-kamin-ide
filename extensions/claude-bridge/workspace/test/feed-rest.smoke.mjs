import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'

// What closes at the end of the chat, or under it, took its height away, and every
// line on the screen moved down by that much. Each frame is read, as the person
// sees it. The IDE postMessage boundary is emulated; this is not Windows CEF evidence.
const id = 'rest-tab'
const tab = { id, status: 'connected', sessionTitle: 'Feed', cwd: '/workspace' }
const row = (n, role, text) => ({ type: role, uuid: `r-${n}`, parentUuid: n ? `r-${n - 1}` : null, _ord: n, _pos: n * 1000, _posEnd: n * 1000 + 999,
  timestamp: new Date(Date.UTC(2026, 10, 10, 10, 0, n)).toISOString(),
  message: role === 'user' ? { role, content: text } : { id: `m-${n}`, role, content: [{ type: 'text', text }] } })
const rows = Array.from({ length: 24 }, (_, n) => row(n, n % 2 ? 'assistant' : 'user', `Line ${n}. ` + 'A sentence of the chat. '.repeat(n % 2 ? 12 : 2)))
const replies = {
  'get-version': 'fixture', 'get-config': { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' },
  'tab:list': [tab], 'tab:list-snapshot': { revision: 1, tabs: [tab] }, 'tab:get-active': id, 'tabs:restore-state': [], 'session:get-saved': [],
  'layout:get': {}, 'skills:list': [], 'vscode:is-available': false, 'mcp:status': [],
  'get-editor-selection': null, 'bridge:server-version': null, 'get-machine-id': 'rest-fixture',
  'hooks:list-pending-plugin-approvals': [], 'base-prompt:get': '', 'notifications:get': {},
  'view:start': { config: { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }, tabs: [tab], persisted: [], activeTabId: id },
  'bridge:server-fetch': { ok: false, status: 404, data: null },
}
const compaction = streaming => ['streaming-entry', { type: 'assistant', uuid: 'stream-compact', parentUuid: null, timestamp: '2026-11-10T10:01:00Z',
  isSidechain: false, __streaming: streaming, __compaction: true, message: { id: 'compact', role: 'assistant', model: 'claude-opus-5-5', content: [] } }]
const panel = waiting => ['session:activity', { hookDriven: true, isWorking: false, promptReady: !waiting, waiting }]
const cases = [
  ['a finished compaction', compaction(true), compaction(false), '[role=status]:has-text("Compacting conversation")'],
  ['a panel of the CLI', panel(true), panel(false), '[data-cli-panel-notice]'],
  ['a permission', ['permission-request', { requestId: 'p1', toolName: 'Write', input: { file_path: '/workspace/a.txt', content: 'x' }, category: 'edit', askedAt: 1 }],
    ['permission-resolved', { requestId: 'p1' }], '.widget-btn'],
  ['a question', ['ask-user-question', { requestId: 'q1', question: 'Which one?', options: ['One', 'Two'] }],
    ['ask-user-resolved', { requestId: 'q1' }], ':text("Which one?")'],
  ['a lost connection', ['tab', { status: 'error', transportFailure: 'closed', retryAttempt: 1 }], ['tab', {}], ':text("No connection")'],
]

test('lines on the screen stay where they are when something at the end of the chat goes', { timeout: 120000 }, async t => {
  const native = await serveShippedPage()
  t.after(() => new Promise(resolve => native.close(resolve)))
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 763, height: 803 }, deviceScaleFactor: 1.25, colorScheme: 'dark' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(({ replies, rows, id }) => {
    // While the frames are watched, a change comes right after one of them was read.
    window.deliver = frame => window.stopWatch ? window.next = frame : window.postMessage(frame, '*')
    window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage(frame) {
      if (frame.kind === 'invoke') queueMicrotask(() => window.postMessage({ kind: 'invoke-reply',
        id: frame.id, generation: frame.generation, ok: true, result: replies[frame.channel] ?? null }, '*'))
      if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') setTimeout(() => {
        window.postMessage({ kind: 'event', channel: 'jsonl-entries', args: [id, rows] }, '*')
        window.postMessage({ kind: 'event', channel: 'jsonl-status', args: [id, { status: 'watching', replayComplete: true }] }, '*')
      }, 50)
    } })
  }, { replies, rows, id })
  await page.goto(`http://127.0.0.1:${native.address().port}`)
  await page.locator('.chat-panel').getByText('Line 23.').waitFor()
  // Heights that are no whole pixels, as most fonts give: their rounding is no change.
  await page.addStyleTag({ content: '[data-row-key] { padding-bottom: 0.37px } .chat-panel { margin-bottom: 0.3px }' })
  let revision = 1
  const push = ([channel, value]) => page.evaluate(frame => window.deliver(frame), channel === 'tab'
    ? { kind: 'event', channel: 'tab:list-changed', args: [[{ ...tab, ...value }], ++revision] }
    : { kind: 'event', channel, args: [id, value] })
  /** How far each row was from its first place in each frame while `act` happened: the greatest way down and up. */
  const watch = async (act, done) => {
    await page.evaluate(() => {
      const host = document.querySelector('.chat-panel'), seen = new Map(), moves = []
      let over = false
      window.stopWatch = () => { over = true; window.stopWatch = null; return moves }
      // The last observer of a frame sees what is painted: what the page's own observers put
      // right is done, and a task between two frames, whose layout nobody saw, is not read.
      const beat = document.body.appendChild(document.createElement('i'))
      beat.style.cssText = 'position:fixed;visibility:hidden;height:1px;width:1px'
      const painted = new ResizeObserver(() => {
        const box = host.getBoundingClientRect()
        for (const el of host.querySelectorAll('[data-row-key]:not([data-live-turn])')) {
          const { top, bottom } = el.getBoundingClientRect(), key = el.dataset.rowKey
          if (bottom > box.top && top < box.bottom && seen.has(key) && Math.abs(top - seen.get(key)) >= 1) moves.push(Math.round(top - seen.get(key)))
          if (!seen.has(key)) seen.set(key, top)
        }
        const { next } = window
        window.next = undefined
        if (next) setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: next })))
      })
      painted.observe(beat)
      const frame = () => {
        if (over) { painted.disconnect(); return beat.remove() }
        beat.style.width = beat.style.width === '1px' ? '2px' : '1px'
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await page.waitForTimeout(100)
    await act()
    await done()
    await page.waitForTimeout(400)
    const moves = await page.evaluate(() => window.stopWatch())
    return { down: Math.max(0, ...moves), up: Math.min(0, ...moves) }
  }
  const shots = process.env.BRIDGE_BROWSER_SCREENSHOT && path.dirname(process.env.BRIDGE_BROWSER_SCREENSHOT)
  const gap = () => page.evaluate(() => { const h = document.querySelector('.chat-panel'); return h.scrollHeight - h.scrollTop - h.clientHeight })
  for (const [name, appear, go, selector] of cases) for (const up of [0, 30, 400]) {
    await t.test(`${name}, ${up ? `${up} px above the end` : 'at the end'}`, async () => {
      await page.evaluate(() => window.__scrollChatToBottom())
      const card = page.locator(selector).first()
      const shown = await watch(() => push(appear), () => card.waitFor())
      assert.equal(shown.down, 0, 'nothing moves down as it appears')
      if (up) {
        await page.locator('.chat-panel').hover()
        await page.mouse.wheel(0, -up)
        await page.waitForTimeout(700)
        assert.ok(Math.abs(await gap() - up) <= 1, `the reader is ${up} px above the end`)
      }
      if (shots) await page.screenshot({ path: path.join(shots, `rest-${name.replaceAll(' ', '-')}-${up}-1.png`) })
      const left = await watch(() => push(go), () => card.waitFor({ state: 'detached' }))
      if (shots) await page.screenshot({ path: path.join(shots, `rest-${name.replaceAll(' ', '-')}-${up}-2.png`) })
      console.log(`# ${name} ${up}: appears ${JSON.stringify(shown)}, goes ${JSON.stringify(left)}`)
      assert.deepEqual(left, { down: 0, up: 0 })
    })
  }
  await t.test('what is written next takes the room first, and the chat follows its end again', async () => {
    await page.evaluate(() => window.__scrollChatToBottom())
    const room = () => page.evaluate(() => document.querySelector('.chat-panel').lastElementChild.getBoundingClientRect().height)
    await push(compaction(true))
    await page.locator('[role=status]:has-text("Compacting conversation")').waitFor()
    await page.waitForTimeout(300)
    await push(compaction(false))
    await page.waitForTimeout(300)
    assert.ok(await room() > 40, `room ${await room()}`)
    const short = await watch(() => push(['jsonl-entries', [row(30, 'user', 'Short.')]]), () => page.locator('.chat-panel').getByText('Short.').waitFor())
    assert.equal(short.down, 0)
    await push(['jsonl-entries', [row(31, 'assistant', 'A long answer. '.repeat(120))]])
    await page.waitForTimeout(500)
    assert.equal(await room(), 0)
    assert.ok(Math.abs(await gap()) <= 1)
  })
  await t.test('a jump up that no wheel made stays where it went', async () => {
    await page.evaluate(() => window.__scrollChatToBottom())
    await page.waitForTimeout(300)
    await page.evaluate(() => { document.querySelector('.chat-panel').scrollTop -= 500 })
    await page.waitForTimeout(400)
    assert.ok(await gap() > 450, `the reader is ${await gap()} px above the end`)
    await page.evaluate(() => window.__scrollChatToBottom())
  })
  await t.test('a taller window shows more of the chat, not room', async () => {
    await push(panel(true))
    await page.locator('[data-cli-panel-notice]').waitFor()
    await push(panel(false))
    await page.waitForTimeout(300)
    await page.setViewportSize({ width: 763, height: 1003 })
    await page.waitForTimeout(300)
    assert.equal(await page.evaluate(() => document.querySelector('.chat-panel').lastElementChild.getBoundingClientRect().height), 0)
    assert.ok(Math.abs(await gap()) <= 1)
  })
  await t.test('the answer of a side question beside running steps comes in one move', async () => {
    await page.evaluate(() => window.__scrollChatToBottom())
    const call = { ...row(41, 'assistant', ''), message: { id: 'm-41', role: 'assistant',
      content: [{ type: 'tool_use', id: 'call-41', name: 'Bash', input: { command: 'sleep 20', description: 'Sleep' } }] } }
    await push(['jsonl-entries', [row(40, 'user', 'Run it.'), call]])
    await push(['session:activity', { hookDriven: true, isWorking: true, promptReady: false }])
    await page.locator('[data-live-turn] .turn-steps-summary').click()
    await page.locator('[data-live-turn] .turn-steps-body').waitFor()
    const asked = { id: 'side-1', text: '/btw How long?', createdAt: Date.now(), cancelable: false, localResponseTitle: 'Side question' }
    await push(['session:submission', { ...asked, state: 'sending', localResponse: '' }])
    await page.locator('.chat-panel').getByText('How long?').waitFor()
    await page.waitForTimeout(400)
    const came = await watch(() => push(['session:submission', { ...asked, state: 'read', committed: true, localResponse: 'Twenty seconds.' }]),
      () => page.locator('.chat-panel').getByText('Twenty seconds.').waitFor())
    console.log(`# side answer: ${JSON.stringify(came)}`)
    assert.equal(came.down, 0, 'the steps have their height at once in their new place')
    await push(['session:activity', { hookDriven: true, isWorking: false, promptReady: true }])
    await page.locator('[data-live-turn]').waitFor({ state: 'detached' })
  })
  assert.deepEqual(errors, [])
})