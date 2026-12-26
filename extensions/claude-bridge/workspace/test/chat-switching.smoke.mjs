import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'

const CHATS = Array.from({ length: 10 }, (_, i) => `chat-${i}`)
const ROWS = 4000

/** A host with ten long chats. The page makes their rows, so nothing but the page holds them. */
function hostOfLongChats({ tabs, config, count }) {
  // Four rows a turn: a question, a call, its result, an answer. The first
  // guess of their heights is far from the real ones, which is what moves the view.
  const row = (tab, i) => {
    const turn = i >> 2, role = i % 2 ? 'assistant' : 'user', call = `${tab}-call-${turn}`
    const text = `**Answer ${turn}** of ${tab}\n\n${`A paragraph with \`code\` and **bold** words. `.repeat(3 + turn % 9)}\n\n${turn % 3 ? `- item ${turn}\n`.repeat(1 + turn % 6) : `\`\`\`ts\nconst value = ${turn}\n\`\`\``}`
    const content = [`Question ${turn} ${'with some more words '.repeat(turn % 7)}`, [{ type: 'tool_use', id: call, name: 'Read', input: { file_path: `src/file-${turn}.ts` } }],
      [{ type: 'tool_result', tool_use_id: call, content: 'export {}\n'.repeat(20) }], [{ type: 'text', text }]][i % 4]
    return { type: role, uuid: `${tab}-${i}`, parentUuid: i ? `${tab}-${i - 1}` : null, _ord: i + 1, _pos: i * 512,
      timestamp: new Date(1.79e12 + i * 1000).toISOString(), message: { id: `${tab}-m${i}`, role, content } }
  }
  const replies = { 'get-version': 'fixture', 'get-config': config, 'tab:list': tabs, 'tab:list-snapshot': { revision: 1, tabs }, 'tab:get-active': tabs[0].id,
    'tabs:restore-state': [], 'session:get-saved': [], 'layout:get': {}, 'skills:list': [], 'mcp:status': [], 'hooks:list-pending-plugin-approvals': [],
    'base-prompt:get': '', 'notifications:get': {}, 'terminal:get-prefs': {}, 'view:start': { config, tabs, persisted: [], activeTabId: tabs[0].id } }
  const event = (channel, ...args) => window.postMessage({ kind: 'event', channel, args }, '*')
  const replay = tab => {
    // In batches, as a host sends them: the rows on the screen are replaced as they come.
    for (let from = 0; from < count; from += 500) event('jsonl-entries', tab, Array.from({ length: 500 }, (_, i) => row(tab, from + i)))
    event('jsonl-status', tab, { status: 'watching', replayComplete: true })
  }
  // A server that takes a chat again from its start: the rows go, then come.
  window.__again = tab => { event('jsonl-status', tab, { status: 'watching', compacted: true, replayComplete: false }); setTimeout(replay, 100, tab) }
  window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage({ kind, id, generation, channel, args }) {
    if (kind === 'invoke') queueMicrotask(() => window.postMessage({ kind: 'invoke-reply', id, generation, ok: true, result: replies[channel] ?? null }, '*'))
    if (channel === 'tab:switch') setTimeout(event, 0, 'tab:switched', args[0])
    if (channel === 'jsonl:request-replay') setTimeout(replay, 20, args[0])
  } })
}

/** What every frame draws. An observer made on each frame is the last one to run
 *  after its layout: nothing of the frame moves between this look and its paint. */
function watchFrames() {
  window.__frames = []
  let observer
  const look = () => {
    const host = document.querySelector('.chat-panel')
    if (!host) return
    const rows = host.querySelectorAll('[data-row-key]'), mark = window.__mark && host.querySelector(`[data-row-key="${window.__mark}"]`)
    window.__frames.push({ chat: rows[0]?.dataset.rowKey.replace(/-\d+$/, ''), text: rows.length ? '' : host.textContent.trim(),
      gap: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight), mark: mark ? Math.round(mark.getBoundingClientRect().top) : null })
  }
  const frame = () => {
    observer?.disconnect()
    observer = new ResizeObserver(look)
    observer.observe(document.documentElement)
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

async function openChats(t, ...scripts) {
  const server = await serveShippedPage()
  t.after(() => new Promise(done => server.close(done)))
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  page.setDefaultTimeout(8000)
  const config = { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }
  const tabs = CHATS.map(id => ({ id, status: 'connected', engine: 'claude', cwd: '/workspace', sessionTitle: id, conversationId: `conversation-${id}` }))
  await page.addInitScript(hostOfLongChats, { tabs, config, count: ROWS })
  for (const script of scripts) await page.addInitScript(script)
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const last = id => page.locator(`.chat-panel [data-row-key="${id}-${ROWS - 1}"]`)
  await last(CHATS[0]).waitFor()
  return { page, last }
}

test('no frame of an opening chat shows another place of it, or an empty conversation', { timeout: 90_000 }, async t => {
  const { page, last } = await openChats(t, watchFrames)
  const frames = async (chat, what, seen = last(chat).waitFor()) => {
    await seen
    await page.waitForTimeout(700)
    const drawn = await page.evaluate(() => window.__frames.splice(0))
    assert.ok(drawn.some(frame => frame.chat === chat), `${what}: the chat was drawn`)
    assert.deepEqual(drawn.filter(frame => frame.text.includes('No messages yet')), [], `${what}: an empty conversation`)
    return drawn.filter(frame => frame.chat === chat)
  }
  const atEnd = (drawn, what) => assert.deepEqual(drawn.filter(frame => Math.abs(frame.gap) > 1), [], `${what}: away from the end`)
  const open = id => page.evaluate(id => { window.__frames.splice(0); void window.bridgeCmd.switchTab(id) }, id)

  atEnd(await frames(CHATS[0], 'page load'), 'page load')
  for (const [chat, what] of [[CHATS[1], 'first opening'], [CHATS[2], 'first opening'], [CHATS[1], 'return'], [CHATS[2], 'return']]) {
    await open(chat)
    atEnd(await frames(chat, what), `${what} of ${chat}`)
  }
  await page.evaluate(id => { window.__frames.splice(0); window.__again(id) }, CHATS[2])
  await page.waitForFunction(() => window.__frames.some(frame => !frame.chat))
  atEnd(await frames(CHATS[2], 'sent again'), 'sent again')

  // The reader leaves the chat above its end, and comes back to the same row.
  await page.locator('.chat-panel').hover()
  for (let step = 0; step < 6; step++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(60) }
  await page.waitForTimeout(500)
  const place = await page.evaluate(() => {
    const host = document.querySelector('.chat-panel'), { top } = host.getBoundingClientRect()
    const row = [...host.querySelectorAll('[data-row-key]')].find(row => row.getBoundingClientRect().bottom > top + 1)
    window.__mark = row.dataset.rowKey
    return Math.round(row.getBoundingClientRect().top)
  })
  await open(CHATS[1])
  await frames(CHATS[1], 'another chat')
  await open(CHATS[2])
  const back = await frames(CHATS[2], 'return to the place', page.waitForFunction(() => window.__frames.some(frame => frame.mark !== null)))
  assert.deepEqual(back.filter(frame => frame.mark === null || Math.abs(frame.mark - place) > 1), [], `away from the place at ${place}`)
})

test('every chat opens at its end, and the ones left behind let their history go', { timeout: 90_000 }, async t => {
  const { page, last } = await openChats(t)
  const gaps = {}
  for (const id of CHATS.slice(1)) {
    await page.evaluate(id => { void window.bridgeCmd.switchTab(id) }, id)
    await last(id).waitFor()
    // The rows take their real heights in the first frames; nothing moves later.
    await page.waitForTimeout(700)
    gaps[id] = await page.locator('.chat-panel').evaluate(host => Math.round(host.scrollHeight - host.scrollTop - host.clientHeight))
  }
  assert.deepEqual(gaps, Object.fromEntries(CHATS.slice(1).map(id => [id, 0])))
  await page.waitForFunction(() => Object.values(window.__jsonlEntries).every(rows => rows.length < 300))
  assert.equal(await page.evaluate(() => Object.keys(window.__jsonlEntries).length), CHATS.length)
})
