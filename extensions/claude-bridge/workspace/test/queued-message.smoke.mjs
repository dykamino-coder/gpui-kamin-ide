import assert from 'node:assert/strict'
import { test } from 'node:test'
import { feedFixture, prompt } from './feed-fixture.mjs'

test('queued bubbles own their actions and keep their geometry when delivered', { timeout: 30000 }, async t => {
  const { page, emit } = await feedFixture(t, [prompt('start', 'Please check the configuration.')])
  await emit('session:submission', { id: 'first', text: 'Also check the streaming setup.', state: 'queued',
    cancelable: true, actions: ['cancel', 'interrupt', 'push'] })
  await emit('session:submission', { id: 'second', text: 'Then report the result.', state: 'queued',
    cancelable: true, actions: ['cancel', 'interrupt'] })
  const first = page.locator('.submission-status[data-submission-id="first"]')
  await first.waitFor()
  await page.waitForTimeout(250)
  await page.evaluate(() => window.__scrollChatToBottom())
  const before = await first.evaluate(el => {
    const bubble = el.parentElement.querySelector('.user-bubble').getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const buttons = [...el.querySelectorAll('button')].map(b => ({ text: b.textContent,
      title: b.title, height: b.getBoundingClientRect().height, y: b.getBoundingClientRect().y }))
    return { bubble: { x: bubble.x, y: bubble.y, right: bubble.right, height: bubble.height },
      footer: { right: box.right, height: box.height }, buttons, text: el.textContent }
  })
  if (process.env.FEED_SHOTS) await page.screenshot({ path: `${process.env.FEED_SHOTS}/queue-${process.env.FEED_VARIANT ?? 'after'}.png` })
  t.diagnostic(JSON.stringify(before))
  assert.deepEqual(before.buttons.map(b => b.text), ['Send now', 'Interrupt and send', 'Cancel'])
  assert(before.buttons.every(b => b.height >= 28 && b.title.length > 10))
  assert.equal(new Set(before.buttons.map(b => b.y)).size, 1, 'one action row')
  assert(Math.abs(before.footer.right - before.bubble.right) < 1, 'actions share the bubble right edge')
  assert(before.text.includes('1 of 2') && before.text.includes('next'))
  // Keyboard focus is visible on the same real button primitive as other forms.
  await first.locator('button').first().focus()
  assert.equal(await first.locator('button').first().evaluate(el => el.matches(':focus-visible')), true)
  assert.notEqual(await first.locator('button').first().evaluate(el => getComputedStyle(el).outlineStyle), 'none')
  const row = page.locator('.jsonl-entry-user').filter({ hasText: 'Also check the streaming setup.' })
  const height = await row.evaluate(el => el.getBoundingClientRect().height)
  await emit('jsonl-entries', [prompt('delivered-first', 'Also check the streaming setup.', 2)])
  await emit('session:submission', { id: 'first', state: 'read', uuid: 'delivered-first' })
  await page.waitForFunction(() => !document.querySelector('[data-submission-id="first"] button'))
  assert.equal(await row.evaluate(el => el.getBoundingClientRect().height), height)
  await emit('session:submission', { id: 'second', state: 'cancelled' })
  await page.waitForFunction(() => !document.querySelector('[data-submission-id="second"] button'))
  assert.equal(await page.locator('.submission-status button').count(), 0)
})
