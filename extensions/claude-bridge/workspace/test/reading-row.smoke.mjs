import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'

const PAGE = 20, STEPS = 60
// As many rows as the live window holds: what is older goes to the archive pages.
const HELD = 4000
const words = 'the reader keeps every measured page near its place while older records arrive above the text'.split(' ')
const prose = (seed, count) => Array.from({ length: count }, (_, i) => words[(seed * 7 + i * 5) % words.length]).join(' ')

/** Rows from one line to several screens: a guessed height is wrong for most of them.
 *  `answer` makes one turn of them all: the mounted window then slides inside one run.
 *  `folded` hides most of a page behind one line, so a page adds little to scroll. */
function record(i, kind) {
  const turn = Math.floor(i / 4)
  const common = { uuid: `row-${i}`, parentUuid: i ? `row-${i - 1}` : null, _pos: i * 1000, _ord: i,
    timestamp: new Date(1.8e12 + i * 1000).toISOString() }
  const user = content => ({ ...common, type: 'user', message: { role: 'user', content } })
  const assistant = block => ({ ...common, type: 'assistant', message: { role: 'assistant', id: `message-${i}`, content: [block] } })
  const folded = [0, ...Array.from({ length: 18 }, (_, k) => 1 + (k % 2)), 3]
  switch (kind === 'answer' && i ? 3 : kind === 'folded' ? folded[i % 20] : i % 4) {
    case 0: return user(prose(turn, 3 + (turn % 50)))
    case 1: return assistant({ type: 'tool_use', id: `call-${kind === 'folded' ? i : turn}`, name: 'Bash', input: { command: `echo ${turn}` } })
    case 2: return user([{ type: 'tool_result', tool_use_id: `call-${kind === 'folded' ? i - 1 : turn}`, content: prose(turn, 20) }])
    default: return assistant({ type: 'text', text: Array.from({ length: 1 + (turn % 5) }, (_, k) =>
      `${prose(i + k, 4 + (k % 5) * 12)}\n\n- ${prose(k, 6)}\n- ${prose(k + 1, 9)}`).join('\n\n') })
  }
}

/** The shipped page on a chat whose host reads older records page by page. */
async function openChat(t, { records, first = PAGE, delay = 30 }) {
  const tab = { id: 'reading-tab', status: 'connected', sessionTitle: 'Reading', cwd: '/workspace' }
  const config = { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }
  const replies = {
    'get-version': 'fixture', 'get-config': config, 'tab:list': [tab], 'tab:list-snapshot': { revision: 1, tabs: [tab] },
    'tab:get-active': tab.id, 'tabs:restore-state': [], 'session:get-saved': [], 'layout:get': {}, 'skills:list': [],
    'vscode:is-available': false, 'mcp:status': [], 'get-machine-id': 'reading-fixture', 'hooks:list-pending-plugin-approvals': [],
    'base-prompt:get': '', 'notifications:get': {},
    'view:start': { config, tabs: [tab], persisted: [], activeTabId: tab.id },
  }
  const server = await serveShippedPage()
  t.after(() => new Promise(resolve => server.close(resolve)))
  const browser = await chromium.launch({ headless: true, args: ['--enable-smooth-scrolling'] }) // as in the client
  t.after(() => browser.close())
  // Tall enough that some line always begins where a wheel step keeps it on the screen.
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } })
  await page.addInitScript(({ replies, records, size, first, delay }) => {
    const send = (channel, ...args) => setTimeout(() => window.postMessage({ kind: 'event', channel, args }, '*'), delay)
    window.pagesRead = 0
    window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage(frame) {
      if (frame.kind === 'invoke') window.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation,
        ok: true, result: replies[frame.channel] ?? null }, '*')
      if (frame.channel === 'jsonl:request-replay') {
        send('jsonl-entries', frame.args[0], records.slice(-first))
        send('jsonl-status', frame.args[0], { status: 'watching', replayComplete: true })
      }
      if (frame.channel === 'jsonl:load-older') {
        const [id, beforePos, , range] = frame.args
        const end = beforePos / 1000, start = Math.max(0, end - size)
        window.pagesRead++
        send('jsonl:older-page', id, { records: records.slice(start, end), beforePos, nextPos: start * 1000,
          fromTs: range?.fromTs ?? '', toTs: range?.toTs ?? '' })
      }
    } })
  }, { replies, records, size: PAGE, first, delay })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const panel = page.locator('.chat-panel')
  await panel.locator('[data-row-key]').first().waitFor()
  await page.waitForTimeout(500)
  await panel.hover()
  return { page, panel }
}

// BR-16. Heights that settle and pages that land above the view must not move
// the text: the browser holds the first visible row, and that row must have its
// real height by then (webview useNearRows). Only a real browser lays rows out.
for (const kind of ['short', 'answer', 'folded', 'archive']) test(`a wheel step up moves the text being read by the wheel and by nothing else: ${kind} turns`, { timeout: 90000 }, async t => {
  const WHEEL = kind === 'answer' ? 400 : 150 // its rows are tall: far enough for the window to slide several times
  const total = kind === 'archive' ? HELD + 600 : 1200
  const { page, panel } = await openChat(t, { records: Array.from({ length: total }, (_, i) => record(i, kind)),
    first: kind === 'archive' ? HELD : PAGE })
  if (kind === 'folded') {
    // At its end the chat follows what is written, but not a row the reader opens.
    const fold = panel.locator('.turn-steps-summary').last()
    const closed = await panel.evaluate(host => host.scrollHeight)
    await fold.click()
    await page.waitForTimeout(500)
    assert.ok(await panel.evaluate(host => host.scrollHeight) > closed + 100, 'the steps are drawn')
    const y = (await fold.boundingBox()).y - (await panel.boundingBox()).y
    assert.ok(y > -1, `the first line of the opened row stays on the screen, now at ${y} px`)
    await fold.click()
    await page.waitForTimeout(500)
    assert.equal(await fold.getAttribute('aria-expanded'), 'false', 'the same button closes it')
  }
  // To the start of the live window: its last rows stand below the archive.
  if (kind === 'archive') await page.waitForFunction(() => {
    if (document.querySelector('[data-cursor][data-loaded]')) return true
    document.querySelector('.chat-panel').scrollTop = 0
  }, null, { timeout: 40000, polling: 100 }).then(() => page.waitForTimeout(1000))
  const wrong = []
  for (let step = 0; step < STEPS; step++) {
    // Every line of text on the screen that is still there after the step, and
    // the way left to the start of what is loaded: the wheel stops at it.
    const room = await panel.evaluate((host, wheel) => {
      const { top, bottom } = host.getBoundingClientRect()
      window.lines = [...host.querySelectorAll('[data-row-key] p, [data-row-key] li, [data-row-key] .entry-text')]
        .map(line => ({ line, top: line.getBoundingClientRect().top }))
        .filter(line => line.top > top + 5 && line.top < bottom - wheel - 50)
      return host.scrollTop
    }, WHEEL)
    await page.mouse.wheel(0, -WHEEL)
    await page.waitForTimeout(500) // a step takes up to 300 ms, and the rows come while the wheel rests
    const moves = await page.evaluate(() => window.lines.map(({ line, top }) => (line.isConnected ? line.getBoundingClientRect().top - top : null)))
    const off = moves.filter(moved => moved === null || Math.abs(moved - Math.min(WHEEL, room)) > 2)
    if (off.length || !moves.length) wrong.push({ step, room: Math.round(room), moved: off.map(px => px && Math.round(px)) })
  }
  if (kind === 'archive') {
    // The left edge of every answer: the pages read from disk keep it.
    const edges = await panel.evaluate(host => {
      const edges = { disk: [], live: [] }
      for (const text of host.querySelectorAll('.assistant-message p'))
        edges[text.closest('[data-cursor]') ? 'disk' : 'live'].push(Math.round(text.getBoundingClientRect().left - host.getBoundingClientRect().left))
      return { disk: [...new Set(edges.disk)], live: [...new Set(edges.live)] }
    })
    t.diagnostic(JSON.stringify(edges))
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
    assert.equal(edges.disk.length, 1, 'answers read from disk stand on one line')
    if (edges.live.length) assert.deepEqual(edges.disk, edges.live, 'an answer read from disk stands where a live one does')
  }
  // Any write of the position ends a wheel step that is under way.
  const written = await panel.evaluate(host => new Promise(done => {
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
    let writes = 0
    Object.defineProperty(host, 'scrollTop', { configurable: true, get: () => own.get.call(host), set: top => { writes++; own.set.call(host, top) } })
    setTimeout(() => { delete host.scrollTop; done(writes) }, 500)
  }))
  assert.equal(written, 0, 'the chat at rest writes no scroll position')
  assert.ok(await page.evaluate(() => window.pagesRead) >= 2, 'the way up goes through pages read from disk')
  assert.deepEqual(wrong, [], `the text moved by something else on ${wrong.length} of ${STEPS} steps`)
})

// At the very top the browser holds no row, and a page that opens inside a
// folded turn renames its line. The reader stays; the history must not run by.
test('a reader who stops at the very top keeps the place while older pages come', { timeout: 60000 }, async t => {
  // Turns of 60 records, all steps but the prompt and the answer: pages end inside them.
  const records = Array.from({ length: 1200 }, (_, i) => {
    const { message, ...row } = record(i, 'short'), at = i % 60
    const said = (role, content) => ({ ...row, type: role, message: { ...message, role, content } })
    if (!at) return said('user', prose(i, 30))
    if (at === 59) return said('assistant', [{ type: 'text', text: prose(i, 90) }])
    return at % 2 ? said('assistant', [{ type: 'tool_use', id: `call-${i}`, name: 'Bash', input: { command: `echo ${i}` } }])
      : said('user', [{ type: 'tool_result', tool_use_id: `call-${i - 1}`, content: 'done' }])
  })
  const { page, panel } = await openChat(t, { records, first: 290, delay: 400 })
  // Faster than the pages come: the wheel stops at the first line that is loaded.
  for (let tries = 0; await panel.evaluate(host => host.scrollTop) > 0; tries++) {
    assert.ok(tries < 100, 'the reader gets to the top')
    await page.mouse.wheel(0, -20000)
    await page.waitForTimeout(30)
  }
  const seen = await panel.evaluate(host => new Promise(done => {
    const { top, bottom } = host.getBoundingClientRect()
    window.line = [...host.querySelectorAll('[data-row-key] p, [data-row-key] li, [data-row-key] .entry-text')]
      .find(line => { const at = line.getBoundingClientRect().top; return at > top && at < bottom - 100 })
    const from = window.line.getBoundingClientRect().top, read = window.pagesRead, moves = []
    const watch = setInterval(() => moves.push(window.line.isConnected ? Math.round(window.line.getBoundingClientRect().top - from) : null), 50)
    setTimeout(() => { clearInterval(watch); done({ moves, pages: window.pagesRead - read, at: Math.round(host.scrollTop) }) }, 5000)
  }))
  assert.ok(seen.pages > 0, 'older pages came while the reader rested')
  assert.deepEqual(seen.moves.filter(px => px === null || Math.abs(px) > 2), [], `the line moved: ${JSON.stringify(seen)}`)
  assert.ok(seen.at > 0, 'the older text stands above the reader')
})
