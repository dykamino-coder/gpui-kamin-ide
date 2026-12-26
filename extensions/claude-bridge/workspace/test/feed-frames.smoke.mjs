// Frame times of the shipped chat page in Linux Chromium: opening a long chat,
// scrolling it, and an answer that is being written below it. The numbers go to
// feed-frames.json beside the run's other evidence. A shared runner is too uneven
// to compare milliseconds, so the test fails on what does not depend on its speed
// (renders, mounted rows, rows that are built again) and on a real freeze only.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { userBubbleFixture } from './user-bubble-fixture.mjs'

const FREEZE_MS = 1000
const MAX_ROWS = 112
const TAB = 'bubble-fixture'
const code = '```ts\nexport const value = (n: number): string => `row ${n}`\n```\n\n'
const answer = n => `**Answer ${n}**\n\n${'A paragraph with `inline code` and **bold** words. '.repeat(1 + n % 5)}\n\n` +
  (n % 3 ? '- one item of a list\n'.repeat(1 + n % 6) : code)

/** 100 turns: a question, a tool call with its result, and an answer in markdown. */
const history = Array.from({ length: 400 }, (_, i) => {
  const n = i + 1, turn = Math.floor(i / 4), part = i % 4
  const role = part % 2 ? 'assistant' : 'user'
  const content = part === 0 ? `Question ${turn} ${'with some more words '.repeat(turn % 7)}`
    : part === 1 ? [{ type: 'tool_use', id: `call-${turn}`, name: 'Read', input: { file_path: `src/file-${turn}.ts` } }]
      : part === 2 ? [{ type: 'tool_result', tool_use_id: `call-${turn}`, content: 'export {}\n'.repeat(20) }]
        : [{ type: 'text', text: answer(turn) }]
  return { type: role, uuid: `m${n}`, _ord: n, _pos: n * 512, timestamp: new Date(1700000000000 + n * 1000).toISOString(),
    message: { id: `r${n}`, role, content } }
})

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

/** Runs `work` in the page and tells how its frames went. */
async function frames(page, work, input) {
  await page.evaluate(() => {
    const times = [], from = performance.now()
    let going = true
    const tick = now => { times.push(now); if (going) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    window.stopFrames = () => {
      going = false
      const gaps = times.slice(1).map((time, i) => time - times[i]).sort((a, b) => a - b)
      const at = share => Math.round((gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * share))] ?? 0) * 10) / 10
      const { totals, longTasks } = window.chatPerfSummary(from)
      return { frames: gaps.length, p50: at(0.5), p95: at(0.95), max: at(1), over50: gaps.filter(gap => gap > 50).length,
        renders: totals['chat:render']?.count ?? 0, renderMs: Math.round(totals['chat:render']?.ms ?? 0),
        longTasks: longTasks.count, longestTask: Math.round(longTasks.maxMs) }
    }
  })
  await page.evaluate(work, input)
  await settle(page)
  return page.evaluate(() => window.stopFrames())
}

test('a long chat opens, scrolls and streams without a freeze', { timeout: 90000 }, async t => {
  const { page, emit } = await userBubbleFixture(t, history)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const rows = page.locator('.chat-panel [data-row-key]')
  await page.locator('.chat-panel [data-row-key="m400"]').waitFor()
  await emit('jsonl-status', { status: 'watching', replayComplete: true })
  await settle(page)
  const report = { open: await page.evaluate(() => {
    const { firstRowsMs, totals, longTasks } = window.chatPerfSummary()
    return { firstRowsMs: Math.round(firstRowsMs), renders: totals['chat:render'].count, renderMs: Math.round(totals['chat:render'].ms),
      longTasks: longTasks.count, longestTask: Math.round(longTasks.maxMs) }
  }) }
  assert.ok(await rows.count() <= MAX_ROWS)

  report.scroll = await frames(page, async () => {
    const panel = document.querySelector('.chat-panel')
    window.mostRows = 0
    // A reader's wheel: one notch in each frame, up through the history and back.
    for (const step of [...Array(120).fill(-160), ...Array(120).fill(160)]) {
      panel.dispatchEvent(new WheelEvent('wheel', { deltaY: step, bubbles: true }))
      panel.scrollTop += step
      await new Promise(resolve => requestAnimationFrame(resolve))
      window.mostRows = Math.max(window.mostRows, panel.querySelectorAll('[data-row-key]').length)
    }
  })
  report.scroll.mostRows = await page.evaluate(() => window.mostRows)
  await page.evaluate(() => window.__scrollChatToBottom())
  await settle(page)

  const stream = content => ({ type: 'assistant', uuid: 'live', __streaming: true, __streamingActiveBlock: 0,
    message: { id: 'live', role: 'assistant', content: [{ type: 'text', text: content }] } })
  await emit('streaming-entry', stream(''))
  await settle(page)
  // The last rows of the history: an answer below them must leave their nodes alone.
  await page.evaluate(() => { window.kept = [...document.querySelectorAll('.chat-panel [data-row-key^="m"]')].slice(-6) })
  const pieces = Array.from({ length: 240 }, (_, i) => i % 24 === 23 ? '\n\n' : `Word ${i} of the \`live\` answer. `)
  report.stream = await frames(page, async ({ pieces, tab }) => {
    for (const appendText of pieces) {
      window.postMessage({ kind: 'event', channel: 'streaming-delta', args: [tab, { msgId: 'live', blockIdx: 0, kind: 'text', appendText }] }, '*')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }, { pieces, tab: TAB })
  await page.waitForFunction(() => document.querySelector('.chat-panel').textContent.includes('Word 238 of the'))
  const [kept, rebuilt] = await page.evaluate(() => [window.kept.length, window.kept.filter(node => !node.isConnected).length])

  t.diagnostic(JSON.stringify(report))
  const evidence = process.env.BRIDGE_BROWSER_SCREENSHOT
  if (evidence) await fs.writeFile(path.join(path.dirname(evidence), 'feed-frames.json'), JSON.stringify(report, null, 2))
  assert.deepEqual(errors, [])
  assert.ok(report.scroll.mostRows <= MAX_ROWS, `${report.scroll.mostRows} rows are mounted`)
  assert.ok(report.scroll.renders <= 60, `${report.scroll.renders} renders for 240 notches of the wheel`)
  assert.equal(kept, 6)
  assert.equal(rebuilt, 0, 'an answer that is being written builds finished rows again')
  assert.ok(report.stream.renders <= report.stream.frames + 2, `${report.stream.renders} renders in ${report.stream.frames} frames`)
  for (const [part, { longestTask }] of Object.entries(report)) assert.ok(longestTask < FREEZE_MS, `${part}: a task of ${longestTask} ms`)
})
