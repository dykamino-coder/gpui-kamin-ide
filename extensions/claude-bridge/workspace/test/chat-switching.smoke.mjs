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
  window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage({ kind, id, generation, channel, args }) {
    if (kind === 'invoke') queueMicrotask(() => window.postMessage({ kind: 'invoke-reply', id, generation, ok: true, result: replies[channel] ?? null }, '*'))
    if (channel === 'tab:switch') setTimeout(event, 0, 'tab:switched', args[0])
    if (channel === 'jsonl:request-replay') setTimeout(() => {
      // In batches, as a host sends them: the rows on the screen are replaced as they come.
      for (let from = 0; from < count; from += 500) event('jsonl-entries', args[0], Array.from({ length: 500 }, (_, i) => row(args[0], from + i)))
      event('jsonl-status', args[0], { status: 'watching', replayComplete: true })
    }, 20)
  } })
}

test('every chat opens at its end, and the ones left behind let their history go', { timeout: 90_000 }, async t => {
  const server = await serveShippedPage()
  t.after(() => new Promise(done => server.close(done)))
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  page.setDefaultTimeout(8000)
  const config = { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }
  const tabs = CHATS.map(id => ({ id, status: 'connected', engine: 'claude', cwd: '/workspace', sessionTitle: id, conversationId: `conversation-${id}` }))
  await page.addInitScript(hostOfLongChats, { tabs, config, count: ROWS })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const last = id => page.locator(`.chat-panel [data-row-key="${id}-${ROWS - 1}"]`)
  await last(CHATS[0]).waitFor()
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
