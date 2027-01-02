// The values under the input are whole at every width of the chat: a narrow row
// gives up the room between them first, then takes a second line. Built page, real
// host; the server behind it is synthetic.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const engines = [{ id: 'claude', name: 'Claude', icon: 'fa-gem' }, { id: 'codex', name: 'ChatGPT', icon: 'fa-robot' }]

test('no value under the input is cut off', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 844 } })
  page.setDefaultTimeout(10000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const id = '00000000-0000-4000-8000-000000000001'
  await fixture.wait(f => f.type === 'session:create')
  const send = frame => fixture.send(id, { sessionId: id, ...frame })
  send({ type: 'agent:preferences', engines, defaultEngine: 'claude' })
  send({ type: 'session:started', engine: 'claude', model: 'claude-haiku-5-5' })
  const cost = (usd, other) => send({ type: 'session:cost', cost: { cost: usd,
    engineCosts: other ? [{ engine: 'codex', usd: other, unpricedTokens: 0 }] : [] } })
  const usage = (percents, contextPercent) => send({ type: 'session:usage', usage: {
    windows: percents.map((percent, i) => ({ id: ['seven_day', 'five_hour'][i], label: ['Week', 'Five hours'][i], percent,
      resetsAt: new Date(Date.now() + 86_400_000).toISOString() })),
    contextPercent, contextTokens: contextPercent * 10_000, contextWindowSize: 1_000_000, model: 'claude-haiku-5-5', effort: null, observedAt: new Date().toISOString() } })
  const row = page.locator('.usage-limits-row')
  const heights = []
  // The count of the context comes later than the cost: it has its room by then.
  const places = async () => {
    const at = []
    for (const width of [320, 390, 600, 900, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      at.push(await row.evaluate(el => Math.round(el.lastElementChild.getBoundingClientRect().left)))
    }
    return at
  }
  cost(0.0075)
  await row.getByText('pending').waitFor()
  const before = await places()
  usage([], 37)
  await row.getByText('370K').waitFor()
  assert.deepEqual(await places(), before)
  for (const [shown, show] of [
    ['$0.0075', () => cost(0.0075)],
    ['21%', () => { cost(10.16, 0.101); usage([21], 37) }],
    ['34%', () => usage([21, 34], 37)],
    ['Compact', () => usage([21, 34], 95)],
  ]) {
    show()
    await row.getByText(shown).first().waitFor()
    for (const width of [320, 390, 430, 600, 900, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const { cut, height } = await row.evaluate(el => {
        const box = el.getBoundingClientRect()
        return { height: box.height, cut: [...el.querySelectorAll(':scope > *, .usage-plan > *')].filter(chip => {
          const { left, right, bottom } = chip.getBoundingClientRect()
          return left < box.left - 0.5 || right > box.right + 0.5 || bottom > box.bottom + 0.5
        }).map(chip => chip.textContent) }
      })
      assert.deepEqual(cut, [], `${shown} at ${width}`)
      if (shown === '$0.0075') heights.push(height)
    }
  }
  // While the values fit, they stay on one line: nothing moves the input.
  assert.equal(new Set(heights).size, 1)
  // The Compact button is taller than a value and comes when the chat is open already.
  const compact = row.getByRole('button', { name: 'Compact' })
  const top = () => row.evaluate(el => el.getBoundingClientRect().top)
  cost(10.16)
  usage([21], 37)
  await compact.waitFor({ state: 'detached' })
  const without = await top()
  usage([21], 95)
  await compact.waitFor()
  assert.equal(await top(), without)
  const [line, button] = await Promise.all([row.boundingBox(), compact.boundingBox()])
  assert.ok(button.y >= line.y && button.y + button.height <= line.y + line.height, 'the button is whole')
})
