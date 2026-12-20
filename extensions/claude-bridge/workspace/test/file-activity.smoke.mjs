// Synthetic upstream, actual workspace client, MCP handlers and browser events.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { trackFiles } from '../acceptance/live-files.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('browser observes both reads and scoped searches on the same file', { timeout: 45000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await fixture.openPage(page)
  await page.evaluate(async cwd => {
    const bridge = window.kaminBridge
    await bridge.createTab({ ...await bridge.getConfig(), cwd })
  }, fixture.root)
  const tab = await firstConversation(page, 10000)
  await fixture.waitForPeer(tab.conversationId)
  const name = 'bridgeweb-acc-file.txt'
  const file = fixture.root + '/' + name
  const before = 'alpha-123'
  const after = 'beta-123'
  const call = (tool, input) => fixture.tool(tool, input, tab.conversationId)
  const results = await trackFiles(page, { tab: tab.id, file, before, after }, async waitForCalls => {
    // The synthetic peer can send the next request before the client has
    // processed the previous result ACK and published its completion.
    await call('Write', { file_path: file, content: before + '\n' })
    await waitForCalls(1)
    await call('Read', { file_path: file })
    await waitForCalls(2)
    await call('Edit', { file_path: file, old_string: before, new_string: after })
    await waitForCalls(3)
    await call('Read', { file_path: file })
    await waitForCalls(4)
    await Promise.all([
      call('Glob', { path: fixture.root, pattern: name }),
      call('Grep', { path: fixture.root, glob: name, pattern: after, output_mode: 'files_with_matches' }),
    ])
  })
  assert.equal(await readFile(file, 'utf8'), after + '\n')
  assert.equal(results.length, 6)
})
