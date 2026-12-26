import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { zipFile } from '../../packages/test-support/zip-file.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

// The browser's own file inputs and its own unpacking, against the actual host.
test('a page installs a picked folder and a picked zip through the browser client', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  const entry = fileURLToPath(new URL('../../packages/browser-client/src/index.ts', import.meta.url))
  const sdk = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'esm' })
  await page.route('**/bridge-client.js', route => route.fulfill({ body: sdk.outputFiles[0].text, contentType: 'text/javascript' }))
  await fixture.openPage(page)
  await page.evaluate(async () => {
    const { createBridgeClient } = await import('/bridge-client.js')
    const client = createBridgeClient()
    await client.connect()
    const input = (id, source) => {
      const picker = Object.assign(document.createElement('input'), { type: 'file', id, webkitdirectory: id === 'folder' })
      picker.onchange = () => {
        window.answer = undefined
        client.extensions.install(source([...picker.files])).then(({ item }) => { window.answer = item.id }, error => { window.answer = error.message })
      }
      document.body.append(picker)
    }
    input('folder', files => ({ files }))
    input('zip', ([zip]) => ({ zip }))
  })
  const answer = async () => (await page.waitForFunction(() => window.answer)).jsonValue()

  const lint = path.join(fixture.root, 'given/lint')
  await mkdir(path.join(lint, 'commands'), { recursive: true })
  await mkdir(path.join(lint, 'node_modules/x'), { recursive: true })
  await writeFile(path.join(lint, 'commands/check.md'), 'Check')
  await writeFile(path.join(lint, 'node_modules/x/index.js'), 'dependency')
  await page.locator('#folder').setInputFiles(lint)
  assert.equal(await answer(), 'plugin/lint@local')
  const installed = JSON.parse(await readFile(path.join(fixture.root, 'home/.kbridge/plugins/installed_plugins.json'), 'utf8')).plugins['lint@local'][0].installPath
  assert.equal(await readFile(path.join(installed, 'node_modules/x/index.js'), 'utf8'), 'dependency')

  const zip = (name, buffer) => page.locator('#zip').setInputFiles({ name, mimeType: 'application/zip', buffer })
  const archive = zipFile({ 'tidy-main/SKILL.md': '---\nname: tidy\n---\nClean', 'tidy-main/scripts/run.sh': '#!/bin/sh\n' })
  await zip('broken.zip', archive.subarray(0, archive.length - 40))
  assert.match(await answer(), /cannot be read/)
  await zip('tidy-main.zip', archive)
  assert.equal(await answer(), 'skill/tidy')
  const home = path.join(fixture.root, 'home/.kbridge')
  assert.equal(await readFile(path.join(home, 'skills/tidy/scripts/run.sh'), 'utf8'), '#!/bin/sh\n')
  assert.deepEqual(await readdir(path.join(home, '.received')), [])
})
