import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { feedFixture, prompt } from './feed-fixture.mjs'
import { traceFrames } from './feed-trace.mjs'

const before = process.env.FEED_VARIANT === 'before'
const check = (condition, message) => { if (!before) assert(condition, message) }
const linked = (id, text, ord, parentUuid) => ({ ...prompt(id, text, ord), parentUuid })
const rows = Array.from({ length: 1000 }, (_, n) => linked(`row-${n}`, `Message ${n}: synthetic layout fixture.`, n + 1, n ? `row-${n - 1}` : 'earlier-49'))

async function frameSample(page, entry) {
  return page.evaluate(async entry => {
    const host = document.querySelector('.chat-panel'), samples = []
    const rowCount = () => document.querySelectorAll('[data-row-key]').length
    const start = performance.now(), initial = host.scrollTop, count = rowCount()
    window.postMessage({ kind: 'event', channel: 'jsonl-entries', args: ['feed-fixture', [entry]] }, '*')
    while (performance.now() - start < 400) {
      await new Promise(requestAnimationFrame)
      samples.push({ ms: performance.now() - start, top: host.scrollTop,
        max: host.scrollHeight - host.clientHeight, rows: rowCount() })
    }
    return { initial, count, samples }
  }, entry)
}

test('first paint, null rows, history anchoring and smooth follow use real layout', { timeout: 60000 }, async t => {
  const { page, emit } = await feedFixture(t, [rows.at(-1)], {}, page => page.addInitScript(() => {
    window.__feedFrames = []
    const sample = () => {
      const host = document.querySelector('.chat-panel'), rows = document.querySelectorAll('[data-row-key]')
      if (host && rows.length && window.__feedFrames.length < 45) {
        const box = rows[rows.length - 1].getBoundingClientRect()
        window.__feedFrames.push({ bottom: box.bottom, top: host.scrollTop, count: rows.length, height: host.scrollHeight })
      }
      if (window.__feedFrames.length < 45) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }))
  await page.waitForTimeout(150)
  await emit('jsonl-entries', rows)
  await emit('jsonl-status', { status: 'watching', replayComplete: true })
  await page.waitForTimeout(900)
  const opening = await page.evaluate(() => window.__feedFrames)
  const openingShift = Math.max(...opening.map(s => s.bottom)) - Math.min(...opening.map(s => s.bottom))
  t.diagnostic(JSON.stringify({ openingFrames: opening.length, openingShift, frames: opening.filter((s, i) => !i || s.bottom !== opening[i - 1].bottom) }))
  check(openingShift < 1, 'first painted bottom row must stay at the same pixel')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  const m0 = await metrics()
  const result = await frameSample(page, linked('new-message', 'New message\n'.repeat(18), 1001, 'row-999'))
  const m1 = await metrics()
  const moving = result.samples.filter(s => s.top > result.initial + 1 && s.top < s.max - 1)
  const windowGrowth = Math.max(...result.samples.map(s => s.rows)) - result.count
  check(Math.abs(result.samples.at(-1).top - result.samples.at(-1).max) < 1, 'follow reaches the bottom')
  check(windowGrowth <= 1, 'animation must not enlarge the render window')
  // CDP CPU time excludes the normal 16.7ms monitor interval.
  const cpuMs = (m1.TaskDuration - m0.TaskDuration) * 1000
  t.diagnostic(JSON.stringify({ fixtureRows: 1000, movingFrames: moving.length, windowGrowth,
    followCompletedMs: result.samples.find(s => Math.abs(s.top - s.max) < 1)?.ms, cpuMs }))
  check(moving.length > 1, 'new message must produce intermediate scroll positions')
  const anchor = () => page.evaluate(() => {
    const host = document.querySelector('.chat-panel'), box = host.getBoundingClientRect()
    const row = [...document.querySelectorAll('[data-row-key]')].filter(r => {
      const b = r.getBoundingClientRect(); return b.top < box.bottom && b.bottom > box.top
    }).at(-1)
    return { key: row?.getAttribute('data-row-key'), y: row?.getBoundingClientRect().top }
  })
  await page.locator('.chat-panel').hover(); await page.mouse.wheel(0, -350)
  await page.waitForTimeout(250)
  const a = await anchor()
  await emit('jsonl-entries', Array.from({ length: 50 }, (_, n) => linked(`earlier-${n}`, 'Earlier history', n - 100, n ? `earlier-${n - 1}` : undefined)))
  await page.waitForTimeout(250)
  const b = await anchor()
  check(a.key === b.key && Math.abs(a.y - b.y) < 1, 'prepend preserves bottom visible row')
  const top = await page.locator('.chat-panel').evaluate(el => el.scrollTop)
  await emit('jsonl-entries', [linked('unpinned-new', 'Do not move the reader.', 1002, 'new-message')])
  await page.waitForTimeout(250)
  const afterAppend = await anchor()
  t.diagnostic(JSON.stringify({ beforeAppend: b, afterAppend, topBefore: top,
    topAfter: await page.locator('.chat-panel').evaluate(el => el.scrollTop) }))
  check(afterAppend.key === b.key && Math.abs(afterAppend.y - b.y) < 1, 'unpinned reader stays put')
  // A skipped thinking-only slot must never become a spacer in the DOM.
  await emit('jsonl-entries', [{ type: 'assistant', uuid: 'null-thinking', _ord: 1003,
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } }])
  await page.waitForTimeout(100)
  check(await page.locator('[data-row-key="null-thinking"]').count() === 0, 'null row has no layout box')
  const c = await anchor(); check(b.key === c.key && Math.abs(b.y - c.y) < 1, 'null row preserves geometry')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => window.__scrollChatToBottom())
  const reduced = await frameSample(page, linked('reduced-new', 'Reduced motion\n'.repeat(8), 1004, 'unpinned-new'))
  check(reduced.samples.every(s => Math.abs(s.top - s.max) < 1), 'reduced motion is immediate')
})

test('live tools keep one status node and constant height through streamed arguments', { timeout: 60000 }, async t => {
  const { page, emit } = await feedFixture(t, [prompt('live-prompt', 'Inspect the configuration.')])
  await emit('session:activity', { isWorking: true, rawTitle: 'Thinking', hookDriven: true })
  const assistant = (uuid, content, streaming = false) => ({ type: 'assistant', uuid, _ord: 2,
    __streaming: streaming, message: { role: 'assistant', content } })
  const stages = [
    assistant('thought-1', [{ type: 'thinking', thinking: 'Inspect' }]),
    assistant('thought-2', [{ type: 'thinking', thinking: 'Verify' }]),
    assistant('args', [{ type: 'tool_use', id: 'tool-1', name: 'Edit', input: {} }], true),
    assistant('call', [{ type: 'tool_use', id: 'tool-1', name: 'Edit', input: { file_path: 'fixture.ts' } }]),
    { type: 'user', uuid: 'result', _ord: 3, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] } },
    assistant('thought-3', [{ type: 'thinking', thinking: 'Continue' }]),
  ]
  let height
  for (const entry of stages) {
    await emit('jsonl-entries', [entry]); await page.waitForTimeout(60)
    const sample = await page.evaluate(() => {
      const status = document.querySelector('[data-live-turn] [role="status"]')
      const same = !window.__feedStatus || window.__feedStatus === status; window.__feedStatus = status
      return { same, count: document.querySelectorAll('[data-live-turn] [role="status"]').length,
        spinners: document.querySelectorAll('.chat-panel .fa-spin').length,
        height: status?.parentElement.getBoundingClientRect().height }
    })
    check(sample.count === 1 && sample.spinners === 1, 'exactly one live indicator')
    check(sample.same, 'streaming and submitted tool use the same DOM status')
    if (height !== undefined) check(height === sample.height, 'live status area keeps its height')
    height = sample.height
  }
  t.diagnostic(JSON.stringify({ liveStates: stages.length, statusHeight: height }))
})

test('per-frame CPU on 1000 rows and optional private owner transcript', { timeout: 120000 }, async t => {
  let input = rows
  let journalRows
  if (process.env.OWNER_TRANSCRIPT) {
    // Private journal stays in the read-only mount; diagnostics contain counts only.
    const tail = []; journalRows = 0
    for await (const line of createInterface({ input: createReadStream(process.env.OWNER_TRANSCRIPT), crlfDelay: Infinity })) {
      if (!line.trim()) continue
      journalRows++; tail.push(line)
      if (tail.length > 1000) tail.shift()
    }
    input = tail.map(line => JSON.parse(line))
  }
  const { page, emit } = await feedFixture(t, input)
  await page.waitForTimeout(1000)
  const report = await traceFrames(page, async () => {
    for (let n = 0; n < 40; n++) {
      await emit('jsonl-entries', [linked(`perf-${n}`, `Performance fixture ${n}`, 100000 + n, n ? `perf-${n - 1}` : input.at(-1)?.uuid)])
      await page.evaluate(() => new Promise(requestAnimationFrame))
    }
  })
  report.inputRows = input.length
  if (journalRows) report.journalRows = journalRows
  check(report.samples > 0 && report.taskCount > 0, 'trace must contain real rendered frames')
  check(await page.locator('[data-row-key="perf-39"]').count() === 1, 'measured updates must reach the rendered window')
  t.diagnostic(JSON.stringify(report))
  check(report.maxFrameCpuMs <= 16, 'per-frame CPU must fit 16ms')
})
