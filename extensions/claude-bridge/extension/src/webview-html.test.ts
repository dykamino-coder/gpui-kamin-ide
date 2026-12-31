import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { loadWebviewHtml, PAGES_DIR } from './webview-html'

// Every Bridge view's page went to it whole through the host socket at each
// start: 10 x 1.7 MB customize, 5 x 2.1 MB tools and 1.8 MB chat = 29 MB, the
// same script 10 and 5 times. The shipped page now names its script, which the
// view reads from disk through its resource URL.

const shipped = path.resolve(__dirname, '../../../../builtin-extensions/claude-bridge')

it.each(['chat', 'tools', 'customize'])('the shipped %s page loads its script from disk', (page) => {
  const html = fs.readFileSync(path.join(shipped, `${page}.html`), 'utf8')
  expect(html.length).toBeLessThan(16 * 1024)
  expect(html).toContain(`<script type="module" crossorigin src="%BRIDGE_ASSET_BASE%/${page}.js"></script>`)
  expect(html).toContain(`<link rel="stylesheet" crossorigin href="%BRIDGE_ASSET_BASE%/${page}.css">`)
  expect(fs.statSync(path.join(shipped, PAGES_DIR, `${page}.js`)).size).toBeGreaterThan(256 * 1024)
  expect(fs.statSync(path.join(shipped, PAGES_DIR, `${page}.css`)).size).toBeGreaterThan(0)
})

it('fills the page script URL with the view resource URL of the pages folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webview-html-'))
  try {
    vi.stubEnv('KAMIN_SHELL_RUN', undefined)
    fs.writeFileSync(path.join(dir, 'chat.html'), '<script type="module" crossorigin src="%BRIDGE_ASSET_BASE%/chat.js"></script>')
    expect(loadWebviewHtml(dir, 'chat.html', 'http://kaminwebview.localhost/__resource/v/C:/ext/pages'))
      .toBe('<script type="module" crossorigin src="http://kaminwebview.localhost/__resource/v/C:/ext/pages/chat.js"></script>')
    expect(loadWebviewHtml(dir, 'missing.html', 'x')).toContain('missing.html missing')
  } finally {
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('changes the cached chat assets on a new launch but keeps the page across host restarts', () => {
  const base = 'http://kaminwebview.localhost/__resource/v/C:/ext/pages'
  const load = () => loadWebviewHtml(shipped, 'chat.html', base)
  try {
    vi.stubEnv('KAMIN_SHELL_RUN', '123-456')
    const first = load()
    for (const ext of ['js', 'css']) {
      expect(first).toContain(`"${base}/chat.${ext}?run=123-456"`)
      expect(first).not.toContain(`"${base}/chat.${ext}"`)
    }
    vi.stubEnv('KAMIN_PARENT_EPOCH', '2')
    expect(load()).toBe(first)
    vi.stubEnv('KAMIN_SHELL_RUN', '123-789')
    expect(load()).toBe(first.replaceAll('123-456', '123-789'))
  } finally {
    vi.unstubAllEnvs()
  }
})
