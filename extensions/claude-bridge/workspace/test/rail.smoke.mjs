import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const HOUR = 3_600_000
const stamp = n => new Date(Date.UTC(2026, 8, 1) + n * 5 * HOUR).toISOString()
const output = process.env.BRIDGE_BROWSER_SCREENSHOT && path.dirname(process.env.BRIDGE_BROWSER_SCREENSHOT)

test('the rail folds the older parts of a long conversation into groups', { timeout: 90000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, colorScheme: 'dark' })
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  await fixture.waitForPeer(tab.conversationId)
  const send = frame => fixture.send(tab.conversationId, frame)
  const rail = page.getByRole('navigation', { name: 'Conversation history' })
  const heads = rail.locator('button[aria-expanded]')
  const marks = rail.locator('[data-seg-key]')
  const message = page.locator('.chat-panel [data-row-key="question"]')

  const show = async parts => {
    const boundaries = Array.from({ length: parts - 1 }, (_, i) => ({ ts: stamp(i + 1) }))
    send({ type: 'jsonl:status', status: 'watching', replayComplete: true,
      segmentIndex: { boundaries, counts: Array.from({ length: parts }, (_, i) => 4 + (i * 7) % 30) } })
  }
  const shot = async name => {
    if (output) await page.screenshot({ path: path.join(output, `rail-${name}.png`) })
  }
  /** Both themes, from the attribute every colour of the page depends on. */
  const shots = async name => {
    const own = await page.evaluate(() => document.documentElement.dataset.theme)
    for (const theme of ['dark', 'light']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
      await page.waitForTimeout(300)
      await shot(`${name}-${theme}`)
    }
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, own)
  }

  /** How far the marks fade at the top and at the bottom of the rail. */
  const fades = () => rail.evaluate(async nav => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    return ['--rail-above', '--rail-below'].map(name => parseFloat(getComputedStyle(nav).getPropertyValue(name)))
  })

  await show(15)
  send({ type: 'jsonl:entries', entries: [
    { type: 'user', uuid: 'question', _pos: 100, timestamp: stamp(700), message: { role: 'user', content: 'Which tests cover the rail?' } },
    { type: 'assistant', uuid: 'answer', parentUuid: 'question', _pos: 200, timestamp: stamp(700), message: { id: 'a', role: 'assistant',
      content: [{ type: 'text', text: 'Unit tests cover how the parts are grouped. This one covers how the rail looks and behaves in a browser.' }] } },
  ] })
  await message.waitFor()
  await marks.nth(14).waitFor()
  assert.equal(await heads.count(), 0)
  await shots('15')
  assert.deepEqual(await fades(), [0, 0], 'a rail that fits does not fade')

  for (const [parts, groups] of [[40, 3], [100, 9], [600, 59]]) {
    await show(parts)
    await heads.nth(groups - 1).waitFor()
    assert.equal(await heads.count(), groups)
    assert.equal(await marks.count(), parts - groups * 10)
    await page.mouse.move(700, 400)
    await shots(`${parts}-folded`)

    const chat = await message.boundingBox()
    const head = heads.nth(1)
    await head.scrollIntoViewIfNeeded()
    await head.hover()
    await page.getByText(/Conversations 11–20 · \d+ messages\s+from/).first().waitFor()
    await shots(`${parts}-tooltip`)
    await head.click()
    assert.equal(await head.getAttribute('aria-expanded'), 'true')
    assert.equal(await marks.count(), parts - groups * 10 + 10)
    await page.mouse.move(700, 400)
    await page.waitForTimeout(400)
    await shots(`${parts}-open`)
    assert.deepEqual(await message.boundingBox(), chat, 'the chat moved when a group opened')

    // The keyboard: the button keeps the focus and closes the group.
    await head.focus()
    await page.keyboard.press('Enter')
    assert.equal(await head.getAttribute('aria-expanded'), 'false')
    assert.ok(await head.evaluate(button => button === document.activeElement))
    await page.evaluate(() => document.activeElement.blur())
  }

  const size = await rail.evaluate(nav => ({ content: nav.scrollHeight, view: nav.clientHeight }))
  assert.ok(size.content > size.view, 'a rail with 59 groups scrolls')
  const heights = await rail.locator('button').evaluateAll(all => [...new Set(all.map(button => button.getBoundingClientRect().height))])
  assert.deepEqual(heights.sort((a, b) => a - b), [8, 12], 'no mark is squeezed')

  for (const [place, expected] of [[0, [0, 24]], [0.5, [24, 24]], [1, [24, 0]]]) {
    await rail.evaluate((nav, part) => { nav.scrollTop = (nav.scrollHeight - nav.clientHeight) * part }, place)
    assert.deepEqual(await fades(), expected, 'only an edge with more marks behind it fades')
    if (place === 0.5) await shots('600-middle')
  }

  await page.setViewportSize({ width: 390, height: 700 })
  await page.waitForTimeout(400)
  await shots('600-narrow')
  await show(40)
  await heads.nth(2).waitFor()
  await heads.nth(1).click()
  await page.mouse.move(300, 400)
  await page.waitForTimeout(400)
  await shots('40-narrow-open')
  const box = await rail.boundingBox()
  assert.ok(box.width < 35, 'the rail stays narrow')
})
