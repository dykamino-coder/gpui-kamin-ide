import assert from 'node:assert/strict'
import test from 'node:test'
import { bubblePrompt, userBubbleFixture } from './user-bubble-fixture.mjs'

// The first Intl formatter of a page loads the locale data: 12 ms in one piece,
// taken from the start of the page or from the task that draws the chat.
test('a chat starts and shows its first rows without the locale data', { timeout: 60_000 }, async t => {
  const rows = [bubblePrompt('question', 'How long is it?', 1), {
    type: 'assistant', uuid: 'answer', _ord: 2, timestamp: '2026-01-05T10:00:03Z',
    message: { id: 'reply', role: 'assistant', content: [{ type: 'text', text: 'Two **metres**.\n\n```ts\nconst long = 2\n```' }] },
  }]
  const { page } = await userBubbleFixture(t, rows)
  await page.addInitScript(() => {
    window.__formatters = []
    for (const name of ['NumberFormat', 'DateTimeFormat', 'RelativeTimeFormat', 'PluralRules']) {
      Intl[name] = new Proxy(Intl[name], { construct(target, args) { window.__formatters.push(name); return new target(...args) } })
    }
  })
  await page.reload()
  await page.locator('.chat-panel [data-row-key="answer"] .hljs-keyword').waitFor()
  assert.match(await page.locator('.chat-panel').innerText(), /Jan 5, 2026/)
  assert.deepEqual(await page.evaluate(() => window.__formatters), [])
})
