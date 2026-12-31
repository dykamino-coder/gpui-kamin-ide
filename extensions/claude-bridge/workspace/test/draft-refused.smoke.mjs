// The host cannot write drafts for a while (a full disk, a folder it may not
// use): the page keeps the text and saves it by itself once the host can.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { waitForHost } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

/** A file stands where the drafts' folder was, so no draft can be read or written. */
function drafts(root) {
  const folder = path.join(root, 'storage', 'workspace-drafts')
  return {
    refuse: async () => { await fs.rename(folder, folder + '-aside'); await fs.writeFile(folder, '') },
    allow: async () => { await fs.rm(folder); await fs.rename(folder + '-aside', folder) },
  }
}

test('a draft the host refuses is kept, survives a reload and is saved without a click', { timeout: 120000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const open = async () => {
    const page = await context.newPage()
    page.setDefaultTimeout(35000) // the longest pause between two tries is 30 s
    await fixture.openPage(page)
    return page
  }
  const state = (page, name) => page.locator(`[data-workspace-draft="${name}"]`)
  const input = page => page.locator('#prompt-input')
  async function saved(page, text) {
    await state(page, 'saved').waitFor()
    assert.equal(await input(page).inputValue(), text)
    await waitForHost(page, 15000, async expected => {
      const id = await window.kaminBridge.getActiveTab()
      return (await window.kaminBridge.invoke('workspace:draft:get', id)).value.text === expected
    }, text)
  }
  const a = await open()
  await a.getByRole('button', { name: 'Start without a folder', exact: true }).click()
  await waitForHost(a, 15000, async () => !!(await window.kaminBridge.listTabs())[0]?.conversationId)
  await input(a).waitFor()
  const top = () => a.locator('.ws-dock').evaluate(element => element.getBoundingClientRect().top)
  const before = await top()
  await input(a).fill('before')
  await saved(a, 'before')
  assert.equal(await a.locator('.ws-draft-status').count(), 0)
  assert.equal(await top(), before)
  const disk = drafts(fixture.root)

  await disk.refuse()
  await input(a).fill('typed while refused')
  await state(a, 'unsaved').waitFor()
  await a.getByRole('button', { name: 'Try now', exact: true }).waitFor()
  assert.equal(await top(), before)
  await input(a).fill('typed while refused, and more')
  await a.waitForTimeout(3000)
  assert.equal(await state(a, 'unsaved').count(), 1)
  await disk.allow()
  await saved(a, 'typed while refused, and more')
  assert.equal(await a.locator('.ws-draft-status').count(), 0)
  assert.equal(await top(), before)

  await disk.refuse()
  await input(a).fill('typed before a reload')
  await state(a, 'unsaved').waitFor()
  await a.reload()
  await a.waitForFunction(() => document.querySelector('#prompt-input')?.value === 'typed before a reload')
  assert.equal(await state(a, 'saved').count(), 0)
  await disk.allow()
  await saved(a, 'typed before a reload')

  const b = await open()
  await saved(b, 'typed before a reload')
  await disk.refuse()
  await input(a).fill('text of the first page')
  await input(b).fill('text of the second page')
  await Promise.all([state(a, 'unsaved').waitFor(), state(b, 'unsaved').waitFor()])
  await disk.allow()
  // One of them is saved first; the other is asked, and keeps its own text meanwhile.
  await state(a, 'conflict').or(state(a, 'saved')).waitFor()
  await state(b, 'conflict').or(state(b, 'saved')).waitFor()
  await waitForHost(a, 15000, async () => true)
  const asked = await Promise.all([a, b].map(page => state(page, 'conflict').count()))
  assert.deepEqual([...asked].sort(), [0, 1])
  const [page, other, own] = asked[0] ? [a, b, 'text of the first page'] : [b, a, 'text of the second page']
  assert.equal(await input(page).inputValue(), own)
  await page.waitForTimeout(3000)
  assert.equal(await state(page, 'conflict').count(), 1, 'nothing is chosen for the person')
  await page.getByRole('button', { name: 'Keep this draft', exact: true }).click()
  await saved(page, own)
  await other.waitForFunction(text => document.querySelector('#prompt-input')?.value === text, own)
})
