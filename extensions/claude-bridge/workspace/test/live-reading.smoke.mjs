import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('scrolling through a live burst and compaction preserves the reading position', { timeout: 45000 }, async (t) => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } })
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  await fixture.waitForPeer(tab.conversationId)
  const send = (frame) => fixture.send(tab.conversationId, frame)
  const stamp = (n) => new Date(1700000000000 + n * 1000).toISOString()
  const group = (start, n) =>
    Array.from({ length: n }, (_, i) => {
      const k = start + i
      if (k === 49 || k === 51) {
        const content = '**Earlier answer**\n\n' + '- a paragraph with `inline code` and a wrapped list item\n'.repeat(50)
        return {
          type: 'assistant',
          uuid: 'm' + k,
          parentUuid: 'm' + (k - 1),
          _pos: k * 100,
          timestamp: stamp(k),
          message: { id: 'reply-' + k, role: 'assistant', content: [{ type: 'text', text: content }] },
        }
      }
      return {
        type: 'user',
        uuid: 'm' + k,
        parentUuid: k === 1 ? null : 'm' + (k - 1),
        _pos: k * 100,
        timestamp: stamp(k),
        message: { role: 'user', content: k === 50 ? 'long history row\n'.repeat(24) : 'QA row ' + k + ' ' + 'variable width '.repeat(k % 6) },
      }
    })
  const host = page.locator('.chat-panel').first()
  const rows = host.locator('[data-row-key]')
  const visible = () =>
    host.evaluate((el) => {
      const top = el.getBoundingClientRect().top
      const row = Array.from(el.querySelectorAll('[data-row-key]')).find(
        (r) => r.getBoundingClientRect().bottom > top + 1,
      )
      return {
        key: row?.dataset.rowKey,
        y: row ? row.getBoundingClientRect().top - top : null,
        gap: el.scrollHeight - el.clientHeight - el.scrollTop,
      }
    })
  const key = (n) => host.locator('[data-row-key="m' + n + '"]')
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  send({ type: 'jsonl:entries', entries: group(1, 60) })
  await key(60).waitFor()
  // Allow the virtual window and the second anchor correction to commit.
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          let n = 6
          const tick = () => (--n ? requestAnimationFrame(tick) : resolve())
          requestAnimationFrame(tick)
        }),
    )
  await settle()
  await host.hover()
  await page.mouse.wheel(0, -340)
  await page.waitForFunction(() => {
    const p = document.querySelector('.chat-panel')
    return p.scrollHeight - p.clientHeight - p.scrollTop > 150
  })
  await settle()
  const initial = await visible()
  assert.ok(initial.key && initial.gap > 150)
  // The previous window contains both a clipped paste and large markdown.
  // They must not change the reading anchor as the window grows.
  send({ type: 'jsonl:entries', entries: group(61, 180) })
  const received = (n) =>
    page.waitForFunction(([id, n]) => window.__jsonlEntries?.[id]?.at(-1)?.uuid === 'm' + n, [tab.id, n])
  await received(240)
  await settle()
  const checkPosition = async (before) => {
    const after = await visible()
    assert.equal(after.key, before.key)
    assert.ok(Math.abs(after.y - before.y) < 4, 'reading position changed ' + JSON.stringify({ before, after }))
    assert.ok((await rows.count()) <= 112)
  }
  await checkPosition(initial)
  await key(50).locator('[data-folded="true"]').waitFor({ state: 'attached' })
  assert.equal(await key(51).locator('.block-text li').count(), 50)
  await key(50).scrollIntoViewIfNeeded()
  await key(50).getByRole('button', { name: 'Expand (24 lines)' }).waitFor()
  await settle()
  // Each approach to the top must reveal older rows, even when the live
  // tail is larger than the initial fetch range.
  for (let i = 0; i < 4 && !(await key(1).count()); i++) {
    const first = () => rows.first().getAttribute('data-row-key')
    const was = await first()
    await host.hover()
    await page.mouse.wheel(0, -1000000)
    await page.waitForFunction(
      (previous) => document.querySelector('.chat-panel [data-row-key]')?.dataset.rowKey !== previous,
      was,
    )
    await settle()
    assert.ok(Number((await first()).slice(1)) < Number(was.slice(1)))
  }
  await key(1).waitFor()
  await settle()
  const beforeCompact = await visible()
  assert.ok(beforeCompact.key)
  send({
    type: 'jsonl:entries',
    entries: [
      { type: 'system', subtype: 'compact_boundary', uuid: 'm241', _pos: 24100, timestamp: stamp(241) },
      ...group(242, 320),
    ],
  })
  await received(561)
  await settle()
  await checkPosition(beforeCompact)
  await host.hover()
  await page.mouse.wheel(0, 1000000)
  await key(561).waitFor()
  await settle()
  assert.ok((await visible()).gap < 3)

  // A short live append follows to the new bottom. Test the final position
  // instead of a frame count, which varies with the speed of the CI runner.
  const waitForBottom = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.chat-panel')
      return el.scrollHeight - el.scrollTop - el.clientHeight < 2
    })
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion })
    const next = reducedMotion === 'reduce' ? 563 : 562
    // Dropping a virtualized row above the viewport can decrease scrollTop.
    // Track the previous last message relative to the viewport instead.
    const previousTop = () => key(next - 1).evaluate((el) => el.getBoundingClientRect().top)
    const before = await previousTop()
    send({ type: 'jsonl:entries', entries: group(next, 1) })
    await key(next).waitFor({ state: 'attached' })
    await waitForBottom()
    const after = await previousTop()
    assert.ok(after < before, JSON.stringify({ reducedMotion, before, after }))
    const visibleTail = await key(next).evaluate((el) => {
      const row = el.getBoundingClientRect()
      const panel = el.closest('.chat-panel').getBoundingClientRect()
      return row.bottom <= panel.bottom + 2 && row.top >= panel.top - 2
    })
    assert.ok(visibleTail, 'the entire new message should be in view')
  }
})
