import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { waitForHost } from './fixtures/host-read.mjs'

test('transient image generation respects motion preferences in a narrow chat', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 360, height: 700 }, reducedMotion: 'no-preference' })
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  const tab = await page.evaluate(async () => window.kaminBridge.createTab(await window.kaminBridge.getConfig()))
  const conversation = await waitForHost(page, 6000, async id =>
    (await window.kaminBridge.listTabs()).find(t => t.id === id)?.conversationId, tab)
  function progress(active) {
    fixture.send(conversation, {
      type: 'streaming:entry', sessionId: conversation,
      entry: {
        type: 'assistant', uuid: 'progress:image', timestamp: new Date().toISOString(),
        __imageGeneration: true, __streaming: active,
        message: { id: 'progress:image', role: 'assistant', content: [] },
      },
    })
  }
  const indicator = page.getByRole('status').filter({ hasText: 'Generating image' })
  progress(true)
  await indicator.waitFor()
  const animations = () => indicator.evaluate(node => node.getAnimations({ subtree: true }).length)
  assert.equal(await animations(), 1)
  const picture = await indicator.locator('svg').boundingBox()
  const caption = await indicator.locator('span').boundingBox()
  assert.ok(caption.y >= picture.y + picture.height)
  assert.ok(Math.abs(caption.x + caption.width / 2 - picture.x - picture.width / 2) < 1)
  assert.ok(await indicator.evaluate(node => node.getBoundingClientRect().right <= innerWidth))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await animations(), 0)
  assert.ok(await indicator.isVisible())
  progress(false)
  await indicator.waitFor({ state: 'detached' })
})
