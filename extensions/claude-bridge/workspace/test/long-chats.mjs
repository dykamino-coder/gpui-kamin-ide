import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'

export const CHATS = Array.from({ length: 10 }, (_, i) => `chat-${i}`)
export const ROWS = 4000

/** A host with ten long chats. The page makes their rows, so nothing but the page holds them. */
function hostOfLongChats({ tabs, config, count, answer, browser, notes, tail, failed, drafts }) {
  const answerOf = answer && new Function(`return (${answer})`)()
  // Four rows a turn: a question, a call, its result, an answer. The first
  // guess of their heights is far from the real ones, which is what moves the view.
  const row = (tab, i) => {
    if (i >= count) return { type: 'permission-mode', permissionMode: 'default', _ord: i + 1, _pos: i * 512 }
    const turn = i >> 2, role = i % 2 ? 'assistant' : 'user', call = `${tab}-call-${turn}`
    const text = `**Answer ${turn}** of ${tab}\n\n${`A paragraph with \`code\` and **bold** words. `.repeat(3 + turn % 9)}\n\n${turn % 3 ? `- item ${turn}\n`.repeat(1 + turn % 6) : `\`\`\`ts\nconst value = ${turn}\n\`\`\``}`
    const content = [`Question ${turn} ${'with some more words '.repeat(turn % 7)}`, [{ type: 'tool_use', id: call, name: 'Read', input: { file_path: `src/file-${turn}.ts` } }],
      [{ type: 'tool_result', tool_use_id: call, content: 'export {}\n'.repeat(20) }], [{ type: 'text', text: answerOf?.(turn) ?? text }]][i % 4]
    return { ...(failed && i % 4 === 3 && { isApiErrorMessage: true, error: 'rate_limit' }), type: role, uuid: `${tab}-${i}`, parentUuid: i ? `${tab}-${i - 1}` : null, _ord: i + 1, _pos: i * 512,
      timestamp: new Date(1.79e12 + i * 1000).toISOString(), message: { id: `${tab}-m${i}`, role, content } }
  }
  const replies = { 'get-version': 'fixture', 'get-config': config, 'tab:list': tabs, 'tab:list-snapshot': { revision: 1, tabs }, 'tab:get-active': tabs[0].id,
    'tabs:restore-state': [], 'session:get-saved': [], 'layout:get': {}, 'skills:list': [], 'mcp:status': [], 'hooks:list-pending-plugin-approvals': [],
    'base-prompt:get': '', 'notifications:get': {}, 'terminal:get-prefs': {}, 'view:start': { config, tabs, persisted: [], activeTabId: tabs[0].id } }
  const event = (channel, ...args) => window.postMessage({ kind: 'event', channel, args }, '*')
  const replay = (tab, first = notes ? count - tail : 0) => {
    // In batches, as a host sends them: the rows on the screen are replaced as they come.
    for (let from = first; from < count + notes; from += 500) event('jsonl-entries', tab, Array.from({ length: Math.min(500, count + notes - from) }, (_, i) => row(tab, from + i)))
    event('jsonl-status', tab, { status: 'watching', replayComplete: true })
  }
  // A server that takes a chat again from its start: the wipe, then the rows.
  window.__again = (tab, wait) => { event('jsonl-status', tab, { status: 'watching', compacted: true, replayComplete: false }); setTimeout(replay, wait, tab) }
  /** The end of a replay in the background: its rows did not come to this page. */
  window.__ended = tab => event('jsonl-status', tab, { status: 'watching', replayComplete: true })
  /** The connection of the shown chat came back: the page asks for a snapshot. */
  window.__reconnected = () => event('bridge:reconnected')
  const older = (tab, before, size) => {
    const end = before / 512, first = Math.max(0, end - size)
    event('jsonl:older-page', tab, { records: Array.from({ length: end - first }, (_, i) => row(tab, first + i)), beforePos: before, nextPos: first * 512, fromTs: '', toTs: '' })
  }
  let shown = tabs[0].id, sent = false
  const snapshot = () => {
    event('workspace:snapshot-start', tabs, shown)
    event('jsonl-status', shown, { status: 'watching', replayComplete: false })
    // A host sends the end of the chat: what the reader paged in is the page's own.
    if (sent && !notes) replay(shown, count - 12)
    else replay(shown)
    sent = true
    event('workspace:snapshot-end')
  }
  const draftOf = tab => ({ revision: drafts[tab] ? 1 : 0, value: { text: drafts[tab]?.text ?? '', attachments: drafts[tab]?.attachments ?? [] } })
  /** A chat chosen outside the page, in the strip of the program: the draft comes with the switch. */
  window.__chosen = tab => { shown = tab; event('tab:list-changed', tabs, 2); event('workspace:draft:state', tab, draftOf(tab)); event('tab:switched', tab) }
  const port = browser ? { onHostMessage(receive) {
    const heard = message => receive(message.data)
    addEventListener('message', heard)
    return () => removeEventListener('message', heard)
  } } : {}
  window.acquireVsCodeApi = () => ({ ...port, getState: () => null, setState() {}, postMessage({ kind, id, generation, channel, args }) {
    if (channel === 'tab:switch') shown = args[0]
    if (channel === 'workspace:sync') setTimeout(snapshot, 20)
    // A busy host answers a question late.
    if (channel === 'workspace:draft:get') return void setTimeout(() => window.postMessage({ kind: 'invoke-reply', id, generation, ok: true, result: draftOf(args[0]) }, '*'), 400)
    if (channel === 'attachment:image') return void setTimeout(() => window.postMessage({ kind: 'invoke-reply', id, generation, ok: true, result: 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=' }, '*'), 600)
    if (kind === 'invoke') queueMicrotask(() => window.postMessage({ kind: 'invoke-reply', id, generation, ok: true, result: replies[channel] ?? null }, '*'))
    if (channel === 'tab:switch') setTimeout(event, 0, 'tab:switched', args[0])
    if (channel === 'jsonl:request-replay') setTimeout(replay, window.__replayAfter ?? 20, args[0])
    if (channel === 'jsonl:load-older') setTimeout(older, window.__olderAfter ?? 200, ...args)
  } })
}

/** What every frame draws. An observer made on each frame is the last one to run
 *  after its layout: nothing of the frame moves between this look and its paint. */
export function watchFrames() {
  window.__frames = []
  let observer
  const look = () => {
    const host = document.querySelector('.chat-panel')
    if (!host) return
    const rows = host.querySelectorAll('[data-row-key]'), mark = window.__mark && host.querySelector(`[data-row-key="${window.__mark}"]`)
    const { top, bottom } = host.getBoundingClientRect()
    const seen = [...rows].map(row => [row.dataset.rowKey, row.getBoundingClientRect()]).filter(([, box]) => box.bottom > top && box.top < bottom)
    window.__frames.push({ seen: Object.fromEntries(seen.map(([key, box]) => [key, Math.round(box.top)])), chat: rows[0]?.dataset.rowKey.match(/chat-\d+/)[0], last: rows[rows.length - 1]?.dataset.rowKey, text: rows.length ? '' : host.textContent.trim(),
      empty: Math.round(bottom - Math.max(top, ...seen.map(([, box]) => box.bottom))), gap: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight), mark: mark ? Math.round(mark.getBoundingClientRect().top) : null })
  }
  const frame = () => {
    observer?.disconnect()
    observer = new ResizeObserver(look)
    observer.observe(document.documentElement)
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

/** `answer`: the text of the answer of a turn. `browser`: the page of the browser host, which asks for snapshots.
 *  `failed`: every turn ends with the card of an error. `drafts`: what waits in the fields, by chat.
 *  `notes`: that many rows that draw nothing end each chat, and are all the host sends with the `tail` rows before them: the rest is paged in. */
export async function openChats(t, { answer, browser: browserHost, notes = 0, tail = 0, failed = false, drafts = {} } = {}, ...scripts) {
  const server = await serveShippedPage()
  t.after(() => new Promise(done => server.close(done)))
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  page.setDefaultTimeout(8000)
  const config = { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }
  const tabs = CHATS.map(id => ({ id, status: 'connected', engine: 'claude', cwd: '/workspace', sessionTitle: id, conversationId: `conversation-${id}` }))
  await page.addInitScript(hostOfLongChats, { tabs, config, count: ROWS, answer: answer?.toString(), browser: !!browserHost, notes, tail, failed, drafts })
  for (const script of scripts) await page.addInitScript(script)
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const last = id => page.locator(`.chat-panel [data-row-key="${id}-${ROWS - 1}"]`)
  await last(CHATS[0]).waitFor()
  return { page, last }
}
