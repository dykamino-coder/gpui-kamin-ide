// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { chatOpened, chatPerfSummary, renderCommitted, timed, timedMarkdown } from './chat-perf'

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

it('adds up where a chat open spends its time, from the open on', async () => {
  const from = performance.now()
  chatOpened()
  timed('chat:ingest', () => 1)
  const start = performance.now()
  timedMarkdown(() => 'html')
  renderCommitted(start, 0)
  expect(chatPerfSummary(from).firstRowsMs).toBeNull()
  renderCommitted(performance.now(), 12)
  await frame()

  const s = chatPerfSummary(from)
  expect(s.totals['chat:ingest']?.count).toBe(1)
  expect(s.totals['chat:render']?.count).toBe(2)
  expect(s.totals['chat:layout']?.count).toBe(2)
  expect(s.totals['chat:markdown']?.count).toBe(1)
  expect(s.firstRowsMs).toBeGreaterThanOrEqual(0)
  expect(chatPerfSummary(performance.now() + 1).firstRowsMs).toBeNull()
  expect(window.chatPerfSummary).toBe(chatPerfSummary)
})

// Layout is timed when the browser lays the rows out for the next frame; reading
// a layout property right after the commit forced one more layout per render.
it('times layout at the next frame instead of forcing it', async () => {
  const from = performance.now()
  renderCommitted(performance.now(), 3)
  expect(chatPerfSummary(from).totals['chat:layout']).toBeUndefined()
  await frame()
  expect(chatPerfSummary(from).totals['chat:layout']?.count).toBe(1)
})

// The page's performance buffer has no limit: every render added two entries
// to it for the page's whole life (3,598 after ~110 turns on the stand).
it('leaves nothing behind in the page performance buffer', async () => {
  const before = performance.getEntriesByType('measure').length + performance.getEntriesByType('mark').length
  for (let i = 0; i < 50; i++) {
    chatOpened()
    timed('chat:ingest', () => i)
    renderCommitted(performance.now(), 5)
  }
  await frame()
  const after = performance.getEntriesByType('measure').length + performance.getEntriesByType('mark').length
  expect(after - before).toBe(0)
})

it('bounds its own history without clearing other page instrumentation', () => {
  performance.mark('other:open')
  performance.measure('other:render', { start: performance.now(), end: performance.now() })
  const from = performance.now()
  for (let i = 0; i < 2100; i++) timed('chat:ingest', () => i)

  expect(chatPerfSummary(from).totals['chat:ingest']?.count).toBe(2000)
  expect(performance.getEntriesByName('other:open', 'mark')).toHaveLength(1)
  expect(performance.getEntriesByName('other:render', 'measure')).toHaveLength(1)
  performance.clearMarks('other:open')
  performance.clearMeasures('other:render')
})
