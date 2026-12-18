import './linux-browser-only.mjs'
import { chromium } from 'playwright'
import { serveShippedPage } from './shipped-page.mjs'

// Only synthetic text crosses the emulated IDE boundary. No desktop is opened.
export async function feedFixture(t, rows = [], options = {}, beforeNavigate) {
  const tab = { id: 'feed-fixture', status: 'connected', engine: 'claude', cwd: '/workspace', sessionTitle: 'Feed fixture' }
  const config = { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace' }
  const replies = {
    'get-version': 'fixture', 'get-config': config, 'tab:list': [tab],
    'tab:list-snapshot': { revision: 1, tabs: [tab] }, 'tab:get-active': tab.id,
    'tabs:restore-state': [], 'session:get-saved': [], 'layout:get': {}, 'skills:list': [],
    'vscode:is-available': false, 'mcp:status': [], 'get-editor-selection': null,
    'bridge:server-version': null, 'get-machine-id': 'feed-fixture',
    'hooks:list-pending-plugin-approvals': [], 'base-prompt:get': '',
    'notifications:get': {}, 'terminal:get-prefs': {},
    'view:start': { config, tabs: [tab], persisted: [], activeTabId: tab.id },
  }
  const server = await serveShippedPage()
  t.after(() => new Promise(resolve => server.close(resolve)))
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, ...options })
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort())
  await page.addInitScript(({ replies, rows, tabId }) => {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage(frame) {
      if (frame.kind === 'invoke') queueMicrotask(() => window.postMessage({ kind: 'invoke-reply',
        id: frame.id, generation: frame.generation, ok: true, result: replies[frame.channel] ?? null }, '*'))
      if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') {
        setTimeout(() => window.postMessage({ kind: 'event', channel: 'jsonl-entries', args: [tabId, rows] }, '*'), 100)
      }
    } })
  }, { replies, rows, tabId: tab.id })
  if (beforeNavigate) await beforeNavigate(page)
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.waitForFunction(() => document.querySelector('.chat-panel'))
  const emit = (channel, value) => page.evaluate(frame => window.postMessage(frame, '*'),
    { kind: 'event', channel, args: [tab.id, value] })
  if (rows.length) await page.waitForFunction(() => window.__jsonlEntries?.['feed-fixture']?.length > 0)
  return { page, emit }
}

export const prompt = (id, text = id, ord = 1) => ({ type: 'user', uuid: id, _ord: ord,
  message: { role: 'user', content: text } })
