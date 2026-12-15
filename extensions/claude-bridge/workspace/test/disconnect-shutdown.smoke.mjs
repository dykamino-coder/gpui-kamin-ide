import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { chromium } from 'playwright'
import { verifyDisconnect } from '../acceptance/disconnect-shutdown.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('a detached PTY keeps working, explicit disconnect retires it and host shutdown reaps the replacement',
  { timeout: 45000 }, async t => {
    const fixture = await previewFixture(t, { terminals: true })
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const context = await browser.newContext()
    const page = await context.newPage()
    await fixture.openPage(page)
    let pid
    const owned = {
      write: writeFile,
      async read(path) {
        try {
          const text = await readFile(path, 'utf8')
          if (path.endsWith('.pid')) pid = Number(text)
          return text
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          return ''
        }
      },
      async stop() {
        assert.ok(Number.isSafeInteger(pid) && pid > 1)
        process.kill(pid, 0)
        assert.deepEqual(await fixture.shutdown(), { code: 0, signal: null, forced: false })
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
      },
    }
    await verifyDisconnect({ page, context, owned }, fixture.root, fixture.openPage)
  })
