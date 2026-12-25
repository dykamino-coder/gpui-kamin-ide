import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir } from 'node:fs/promises'
import { userBubbleFixture, bubblePrompt } from './user-bubble-fixture.mjs'

test('user bubble keeps its metadata, its queue controls sit under it, and delivery does not move it', { timeout: 60000 }, async t => {
  const text = 'Please verify the workspace configuration.'
  const { page, emit } = await userBubbleFixture(t, [bubblePrompt('intro', 'The synthetic workspace is ready.')])
  await emit('session:submission', { id: 'queued', uuid: 'queued', text,
    createdAt: Date.parse('2026-12-17T10:00:00Z'), state: 'queued', actions: ['cancel', 'interrupt', 'push'] })
  const bubble = page.locator('.user-bubble').last()
  await page.locator('[data-state="queued"]').first().waitFor()
  if (process.env.BUBBLE_EVIDENCE) {
    await mkdir(process.env.BUBBLE_EVIDENCE, { recursive: true })
    await page.screenshot({ path: `${process.env.BUBBLE_EVIDENCE}/user-bubble.png` })
  }
  await page.waitForFunction(() => document.querySelector('.submission-actions button'))
  assert.equal(await page.locator('[aria-label="User"]').count(), 0)
  const status = page.locator('.user-message > .submission-status')
  assert.match(await status.innerText(), /Queued/)
  assert.equal(await bubble.locator('.submission-status').count(), 0)
  const date = bubble.locator('.user-message-meta > span').first()
  assert.ok((await date.getAttribute('title')).includes('2026'))
  assert.ok(await date.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 10))
  const buttons = status.locator('.submission-actions button')
  assert.deepEqual(await buttons.allTextContents(), ['Send now', 'Interrupt and send', 'Cancel'])
  for (const button of await buttons.all()) {
    assert.ok((await button.boundingBox()).height >= 28)
    assert.ok(await button.getAttribute('title'))
    await button.focus()
    assert.equal(await button.evaluate(el => el === document.activeElement), true)
    assert.equal(await button.evaluate(el => getComputedStyle(el).outlineStyle), 'solid')
  }
  const before = await bubble.boundingBox()
  const rowsBefore = await page.locator('.user-bubble').allInnerTexts()
  const textBefore = await bubble.locator('.entry-text').boundingBox()
  await emit('jsonl-entries', [bubblePrompt('intro', 'The synthetic workspace is ready.'), bubblePrompt('queued', text, 2)])
  await emit('session:submission', { id: 'queued', uuid: 'queued', state: 'read', committed: true, actions: [] })
  await page.waitForFunction(() => !document.querySelector('.submission-status'))
  const after = await bubble.boundingBox()
  const textAfter = await bubble.locator('.entry-text').boundingBox()
  assert.deepEqual(after, before, `delivery preserves the entire bubble rectangle: ${JSON.stringify({ rowsBefore,
    rowsAfter: await page.locator('.user-bubble').allInnerTexts() })}`)
  assert.deepEqual(textAfter, textBefore, 'delivery preserves text wrapping and position')
  assert.doesNotMatch(await bubble.locator('..').innerText(), /Queued/)
  await emit('session:submission', { id: 'second', state: 'queued', text: 'Second queued question', actions: ['cancel'] })
  await emit('session:submission', { id: 'third', state: 'queued', text: 'Third queued question', actions: [] })
  await page.waitForFunction(() => document.body.innerText.includes('2 of 2'))
  await page.waitForFunction(() => document.body.innerText.includes('1 of 2'))
  assert.match(await page.locator('.submission-status').allInnerTexts().then(v => v.join(' ')), /1 of 2[\s\S]*next/)
  await emit('session:submission', { id: 'second', state: 'cancelled', actions: [] })
  await page.waitForFunction(() => !document.body.innerText.includes('Second queued question'))
})

test('rendered line threshold, ten-line clipping, full copy and expansion survive feed growth', { timeout: 60000 }, async t => {
  const text = Array.from({ length: 21 }, (_, i) => `Line ${i + 1} — synthetic verification text`).join('\n')
  const { page, emit } = await userBubbleFixture(t, [bubblePrompt('twenty', text.split('\n').slice(0, 20).join('\n'))])
  const bubble = page.locator('.user-bubble').first()
  await bubble.waitFor()
  assert.equal(await bubble.locator('.user-text-toggle').count(), 0, JSON.stringify(await bubble.evaluate(el => {
    const text = el.querySelector('.entry-text'), css = getComputedStyle(text)
    return { width: text.getBoundingClientRect().width, height: text.scrollHeight, lineHeight: css.lineHeight,
      font: css.font, label: el.querySelector('.user-text-toggle')?.textContent }
  })))
  await emit('jsonl-entries', [bubblePrompt('twenty-one', text, 2)])
  const long = page.locator('.user-bubble').last()
  await long.getByRole('button', { name: 'Expand (21 lines)', exact: true }).waitFor()
  const clip = long.locator('.user-text-clip')
  const lineHeight = await long.locator('.entry-text').evaluate(el => parseFloat(getComputedStyle(el).lineHeight))
  assert.ok(Math.abs((await clip.boundingBox()).height - 10 * lineHeight) < 1)
  await long.getByRole('button', { name: 'Copy message', exact: true }).click()
  await page.waitForFunction(text => window.__bubbleCopied === text, text)
  await long.getByRole('button', { name: 'Expand (21 lines)', exact: true }).click()
  await emit('jsonl-entries', [bubblePrompt('later', 'A later message', 3)])
  assert.equal(await page.getByRole('button', { name: 'Collapse', exact: true }).count(), 1)
  // Без переводов строк: порог зависит от реальных переносов по ширине.
  const wrapped = 'Rendered wrapping must count words across the bubble width. '.repeat(35)
  await emit('jsonl-entries', [bubblePrompt('wrapped', wrapped, 4)])
  await page.waitForFunction(text => {
    const row = [...document.querySelectorAll('.user-bubble')].at(-1)
    const content = row?.querySelector('.entry-text')
    if (content?.textContent !== text) return false
    const lines = Math.round(content.scrollHeight / parseFloat(getComputedStyle(content).lineHeight))
    return row.querySelector('.user-text-toggle')?.textContent === `Expand (${lines} lines)`
  }, wrapped)
  const wrappedBubble = page.locator('.user-bubble').last()
  await wrappedBubble.locator('.user-text-toggle').waitFor()
  const expected = await wrappedBubble.locator('.entry-text').evaluate(el => Math.round(el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight)))
  assert.equal(await wrappedBubble.locator('.user-text-toggle').textContent(), `Expand (${expected} lines)`)
  await page.setViewportSize({ width: 650, height: 800 })
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('.user-bubble')].at(-1)
    const text = row.querySelector('.entry-text')
    const lines = Math.round(text.scrollHeight / parseFloat(getComputedStyle(text).lineHeight))
    return row.querySelector('.user-text-toggle').textContent === `Expand (${lines} lines)`
  })
})

test('large pasted messages count rendered lines across measurement chunks', { timeout: 60000 }, async t => {
  const { page, emit } = await userBubbleFixture(t, [bubblePrompt('intro', 'Large paste verification')])
  const examples = [
    'Words near a chunk boundary must wrap exactly as the complete paragraph. '.repeat(700),
    Array.from({ length: 700 }, (_, i) => `Line ${i}: pasted text\n`).join(''),
    'unbroken'.repeat(6000),
    ('Перенос в длинной строке 😀 '.repeat(115) + '\n\nКороткая строка\n').repeat(4),
    ('x'.repeat(1535) + '\n').repeat(4),
    'かな交じり文'.repeat(990),
  ]
  for (const [index, text] of examples.entries()) {
    await emit('jsonl-entries', [bubblePrompt(`paste-${index}`, text, index + 2)])
    const bubble = page.locator(`[data-row-key="paste-${index}"] .user-bubble`)
    const toggle = bubble.getByRole('button', { name: /^Expand \(\d+ lines\)$/ })
    await toggle.waitFor()
    const label = await toggle.textContent()
    await toggle.click()
    assert.equal(await bubble.locator('.entry-text').textContent(), text)
    const actual = await bubble.locator('.entry-text').evaluate(el =>
      Math.round(el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight)))
    assert.equal(label, `Expand (${actual} lines)`, `large paste ${index} uses the full rendered line count`)
  }
})
