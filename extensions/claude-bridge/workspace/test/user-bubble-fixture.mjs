import './linux-browser-only.mjs'
import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'

// Только синтетические сообщения и скрытый Chromium, без рабочего стола.
export async function userBubbleFixture(t, rows, requestPage) {
  const link = entries => entries.map((entry, i) => ({ ...entry, parentUuid: entries[i - 1]?.uuid ?? null }))
  let history = link(rows)
  const tab = { id: 'bubble-fixture', status: 'connected', engine: 'claude', cwd: '/workspace', sessionTitle: 'Bubble fixture' }
  const config = { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }
  const replies = {
    'get-version': 'fixture', 'get-config': config, 'tab:list': [tab],
    'tab:list-snapshot': { revision: 1, tabs: [tab] }, 'tab:get-active': tab.id,
    'tabs:restore-state': [], 'session:get-saved': [], 'layout:get': {}, 'skills:list': [],
    'vscode:is-available': false, 'mcp:status': [], 'get-editor-selection': null,
    'bridge:server-version': null, 'get-machine-id': 'bubble-fixture',
    'hooks:list-pending-plugin-approvals': [], 'base-prompt:get': '',
    'notifications:get': {}, 'terminal:get-prefs': {},
    'view:start': { config, tabs: [tab], persisted: [], activeTabId: tab.id },
  }
  const server = await serveShippedPage()
  t.after(() => new Promise(resolve => server.close(resolve)))
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, locale: 'en-US' })
  if (requestPage) await page.exposeFunction('requestHistoryPage', requestPage)
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort())
  await page.addInitScript(({ replies, rows, tabId }) => {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage(frame) {
      if (frame.kind === 'invoke') {
        if (frame.channel === 'write-clipboard') window.__bubbleCopied = frame.args[0]
        queueMicrotask(() => window.postMessage({ kind: 'invoke-reply', id: frame.id,
          generation: frame.generation, ok: true, result: replies[frame.channel] ?? null }, '*'))
      }
      if (frame.kind === 'send' && window.requestHistoryPage &&
          ['jsonl:load-older', 'jsonl:load-segment', 'jsonl:boundaries'].includes(frame.channel)) {
        void window.requestHistoryPage(frame.channel, frame.args).then(([channel, value]) =>
          window.postMessage({ kind: 'event', channel, args: [tabId, value] }, '*'))
      }
      if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') {
        setTimeout(() => window.postMessage({ kind: 'event', channel: 'jsonl-entries', args: [tabId, rows] }, '*'), 100)
      }
    } })
  }, { replies, rows: history, tabId: tab.id })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.waitForFunction(() => window.__jsonlEntries?.['bubble-fixture']?.length > 0)
  const emit = (channel, value) => {
    if (channel === 'jsonl-entries') {
      // The host delivers a full snapshot, with ancestry connecting its rows.
      const merged = new Map(history.map(entry => [entry.uuid, entry]))
      for (const entry of value) merged.set(entry.uuid, entry)
      value = history = link([...merged.values()])
    }
    return page.evaluate(frame => window.postMessage(frame, '*'),
      { kind: 'event', channel, args: [tab.id, value] })
  }
  return { page, emit }
}

export const bubblePrompt = (id, text, ord = 1) => ({ type: 'user', uuid: id, submissionId: id,
  timestamp: '2026-12-17T10:00:00Z', _ord: ord, message: { role: 'user', content: text } })
