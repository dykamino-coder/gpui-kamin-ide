// Tool use counts per session dedupe repeats (a reconnect re-sends the recent
// tail) without holding every tool_use id the session ever produced: the ids
// remembered are a bounded window of the most recent ones. A replay from the
// start resets the tab, so nothing older than the window comes back.
import { beforeEach, expect, it } from 'vitest'
import { TOOL_USAGE_SEEN_MAX, recordToolUsage, resetToolUsage, toolUsageForTab, toolUsageSeenCount } from './tool-usage'

const use = (id: string, name = 'Read') => ({
  type: 'assistant', uuid: `r-${id}`, timestamp: '2026-12-09T00:00:00Z',
  message: { content: [{ type: 'tool_use', id, name }] },
})
const count = (tabId: string) => toolUsageForTab(tabId).reduce((sum, t) => sum + t.count, 0)

beforeEach(() => resetToolUsage('t'))

it('counts each tool use once across repeats', () => {
  recordToolUsage('t', [use('a'), use('b')])
  recordToolUsage('t', [use('b'), use('c')])
  expect(count('t')).toBe(3)
})

it('remembers a bounded window of ids and still dedupes a repeat of the recent tail', () => {
  const all = Array.from({ length: TOOL_USAGE_SEEN_MAX + 50 }, (_, i) => use(`id-${i}`))
  recordToolUsage('t', all)
  expect(toolUsageSeenCount('t')).toBeLessThanOrEqual(TOOL_USAGE_SEEN_MAX)
  recordToolUsage('t', all.slice(-100))
  expect(count('t')).toBe(TOOL_USAGE_SEEN_MAX + 50)
})
