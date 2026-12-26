// Linux, built workspace and extension. Run with node --test test/history-load.bench.mjs.
// BRIDGE_HISTORY_DENSE=1 exercises the same jumps with every non-boundary row visible.
// Keep the source on the Node side so Chromium only retains the pages it requested.
import './linux-browser-only.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { userBubbleFixture } from './user-bubble-fixture.mjs'

const dense = process.env.BRIDGE_HISTORY_DENSE === '1'
const length = 63572
const span = 1715
const stamp = n => new Date(1700000000000 + n * 1000).toISOString()
const boundaries = Array.from({ length: 37 }, (_, i) => {
  const pos = (i + 1) * span + 1
  return { pos, ts: stamp(pos) }
})
// Mix user and assistant rows with bookkeeping like a real CLI transcript.
const isMessage = n => {
  const slot = (n - 1) % span
  if (dense) return n === 1 || slot !== 0
  return n === 1 || n === length || slot === span - 1 || slot % 12 === 1 || slot % 12 === 2
}
const counts = Array.from({ length: boundaries.length + 1 }, () => 0)
for (let n = 1; n <= length; n++) if (isMessage(n)) counts[Math.floor((n - 1) / span)]++
const index = { boundaries, counts }

function row(n) {
  const base = { uuid: 'm' + n, parentUuid: n > 1 ? 'm' + (n - 1) : null, timestamp: stamp(n), _pos: n, _ord: n }
  if (n > 1 && (n - 1) % span === 0) return { ...base, type: 'system', subtype: 'compact_boundary' }
  if (!isMessage(n)) return { ...base, type: 'cost-state' }
  if (n % 2) return { ...base, type: 'user', message: { role: 'user', content: 'request ' + n + '\nline'.repeat(n % 25) } }
  const text = '**Answer ' + n + '**\n\n' + '- Some text with `code`.\n'.repeat(n % 8)
  return { ...base, type: 'assistant', message: { role: 'assistant', id: 'r' + n, content: [{ type: 'text', text }] } }
}

test('walk all 38 segments twice with bounded history', { timeout: dense ? 390000 : 300000 }, async t => {
  const seen = new Set()
  const errors = []
  const position = ts => boundaries.find(b => b.ts === ts)?.pos
  function read({ fromTs, toTs }, before = Infinity, count = 200) {
    const end = Math.min(before, position(toTs) ?? length + 1)
    const start = Math.max(position(fromTs) ?? 1, end - count)
    return Array.from({ length: end - start }, (_, i) => {
      seen.add(start + i)
      return row(start + i)
    })
  }
  const live = read({ fromTs: boundaries.at(-1).ts })
  const { page, emit } = await userBubbleFixture(t, live, (channel, args) => {
    if (channel === 'jsonl:boundaries') return ['jsonl:boundaries-result', index]
    if (channel === 'jsonl:load-segment') {
      const range = { fromTs: args[1], toTs: args[2] }
      return ['jsonl:segment-page', { ...range, records: read(range) }]
    }
    const [, beforePos, count, range = {}] = args
    const records = read(range, beforePos, count)
    return ['jsonl:older-page', { fromTs: '', toTs: '', ...range, beforePos, records, nextPos: records[0]?._pos }]
  })
  page.on('pageerror', err => errors.push(err.message))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await emit('jsonl:boundaries-result', index)
  await emit('jsonl-status', { status: 'watching', replayComplete: true })
  const tabs = page.locator('[data-seg-key]')
  await tabs.nth(boundaries.length).waitFor()
  const host = page.locator('.chat-panel').first()
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const sample = async () => {
    await cdp.send('HeapProfiler.collectGarbage')
    const { metrics } = await cdp.send('Performance.getMetrics')
    return {
      heap: metrics.find(m => m.name === 'JSHeapUsedSize').value,
      dom: await page.locator('*').count(),
      rows: await host.locator('[data-row-key]').count(),
      stored: await page.evaluate(() => window.__jsonlEntries['bubble-fixture'].length),
    }
  }
  await settle()
  const baseline = await sample()
  for (let pass = 1; pass <= 2; pass++) {
    const started = performance.now()
    // Start after the GC in sample() and stop before the next one.
    const monitor = await page.evaluateHandle(() => {
      const totals = { longestTask: 0, tasksOver100ms: 0, longestFrame: 0 }
      const record = entries => {
        for (const entry of entries) {
          if (entry.entryType === 'longtask') {
            totals.longestTask = Math.max(totals.longestTask, entry.duration)
            if (entry.duration > 100) totals.tasksOver100ms++
          } else {
            totals.longestFrame = Math.max(totals.longestFrame, entry.duration)
          }
        }
      }
      const observer = new PerformanceObserver(list => record(list.getEntries()))
      observer.observe({ entryTypes: ['longtask', 'long-animation-frame'] })
      return () => {
        record(observer.takeRecords())
        observer.disconnect()
        return totals
      }
    })
    seen.clear()
    for (const entry of live) seen.add(entry._pos)
    let peakRows = 0
    for (let i = 0; i < boundaries.length; i++) {
      const start = i ? boundaries[i - 1].pos : 1
      await tabs.nth(i).evaluate(button => button.click())
      await host.locator('[data-row-key="m' + (boundaries[i].pos - 1) + '"]').waitFor()
      const firstMessage = i ? start + 1 : start
      const first = host.locator('[data-row-key="m' + firstMessage + '"]')
      for (let turn = 0; turn < 160 && !(await first.count()); turn++) {
        // Move up one mounted window. Jumping to absolute zero would skip
        // the boundary when the final page includes the preceding segment.
        await host.evaluate(el => {
          const row = el.querySelector('[data-row-key]')
          const delta = row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top : 0
          el.scrollTop = Math.max(0, el.scrollTop + Math.min(0, delta) - el.clientHeight)
          el.dispatchEvent(new WheelEvent('wheel', { deltaY: -800, bubbles: true }))
          el.dispatchEvent(new Event('scroll'))
        })
        await settle()
      }
      assert.ok(seen.has(start), 'unreachable segment start ' + i)
      assert.equal(await first.count(), 1, 'missing first message in segment ' + i)
      if (i % 10 === 0) t.diagnostic('pass ' + pass + ' reached segment ' + i)
      peakRows = Math.max(peakRows, await host.locator('[data-row-key]').count())
    }
    await tabs.last().evaluate(button => button.click())
    await host.locator('[data-row-key="m' + length + '"]').waitFor()
    await settle()
    const timing = await monitor.evaluate(stop => stop())
    await monitor.dispose()
    const elapsed = performance.now() - started
    const immediate = await sample()
    // The reader keeps the larger window briefly in case they scroll up
    // again. Compare memory at the same mounted tail size as the cold page.
    await page.waitForFunction(rows => {
      const el = document.querySelector('.chat-panel')
      return el && el.scrollHeight - el.clientHeight - el.scrollTop < 2 &&
        el.querySelectorAll('[data-row-key]').length === rows
    }, baseline.rows, { timeout: 8000 })
    const retained = await sample()
    t.diagnostic(JSON.stringify({ dense, pass, coverage: seen.size, peakRows, timing, ms: elapsed, baseline, immediate, retained }))
    assert.ok(immediate.rows <= 112)
    assert.ok(immediate.stored <= 1024)
    assert.equal(retained.rows, baseline.rows)
    assert.equal(seen.size, length)
    assert.deepEqual(errors, [])
    assert.ok(peakRows < 512)
    assert.ok(retained.rows <= 112)
    assert.ok(retained.stored <= 1024)
  }
})
