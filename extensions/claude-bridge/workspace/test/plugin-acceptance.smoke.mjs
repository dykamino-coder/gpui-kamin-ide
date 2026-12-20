import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { verifyLsp, verifyMonitors } from '../acceptance/plugin-checks.mjs'
import { command, poll } from '../acceptance/resources.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { homeEnvironment } from '../../packages/test-support/home-env.mjs'

test('composed plugin checks see real LSP documents and a monitor notification through the synthetic upstream',
  { timeout: 60000 }, async t => {
    const fixture = await previewFixture(t, { conversations: true })
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage()
    await fixture.openPage(page)
    const { root } = fixture
    const owned = {
      write: writeFile,
      read: path => readFile(path, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return ''
      }),
      exec: (script, input) => command('env', [
        ...Object.entries(homeEnvironment(join(root, 'home'))).map(([key, value]) => `${key}=${value}`),
        process.execPath, '-e', script,
      ], { input }),
    }
    async function session() {
      const id = await page.evaluate(async cwd => {
        const b = window.kaminBridge
        return b.createTab({ ...await b.getConfig(), cwd })
      }, root)
      await poll(() => page.evaluate(async id =>
        (await window.kaminBridge.listTabs()).find(tab => tab.id === id)?.conversationId, id))
      return id
    }
    await verifyLsp(page, owned, root, session, async (id, input, expected, afterRestart) => {
      const conversation = await page.evaluate(async id =>
        (await window.kaminBridge.listTabs()).find(tab => tab.id === id).conversationId, id)
      const response = await fixture.tool('LspHover', input, conversation)
      assert.ok(response.result.content.some(item => item.text?.includes('fixture hover: ' + expected)))
      if (!afterRestart) return
      for (const tool of ['LspDefinition', 'LspReferences']) {
        const locations = await fixture.tool(tool, input, conversation)
        assert.equal(locations.result.content[0].text, 'file://' + input.file + ':2:3')
      }
      const diagnostics = await fixture.tool('LspDiagnostics', { file: input.file }, conversation)
      assert.equal(diagnostics.result.content[0].text,
        '[Warning] ' + input.file + ':2:3 ' + expected + ' (workspace-fixture) [fixture-warning]')
    })
    await verifyMonitors(page, owned, root, session, async (_tab, marker) => {
      const sent = await fixture.wait(frame => frame.type === 'session:submitText' && frame.data.includes(marker))
      assert.ok(sent.data.includes('plugin: acceptance-monitor@local'))
    })
  })
