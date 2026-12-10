// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { chatOpened, chatPerfSummary, renderCommitted, timed, timedMarkdown } from './chat-perf'

it('adds up where a chat open spends its time, from the open on', () => {
  const from = performance.now()
  chatOpened()
  timed('chat:ingest', () => 1)
  const start = performance.now()
  timedMarkdown(() => 'html')
  let laidOut = false
  renderCommitted(start, () => (laidOut = true), 0)
  expect(chatPerfSummary(from).firstRowsMs).toBeNull()
  renderCommitted(performance.now(), () => {}, 12)

  const s = chatPerfSummary(from)
  expect(laidOut).toBe(true)
  expect(s.totals['chat:ingest']?.count).toBe(1)
  expect(s.totals['chat:render']?.count).toBe(2)
  expect(s.totals['chat:layout']?.count).toBe(2)
  expect(s.totals['chat:markdown']?.count).toBe(1)
  expect(s.firstRowsMs).toBeGreaterThanOrEqual(0)
  expect(window.chatPerfSummary).toBe(chatPerfSummary)
})
