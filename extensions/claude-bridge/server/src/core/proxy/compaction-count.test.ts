import { afterEach, expect, it, vi } from 'vitest'
import type { SynthAssistantEntry } from './entry-synthesizer'
import { LiveView } from './mitm-live-view'
import type { NativeMitmOptions } from './mitm-options'

afterEach(() => void vi.useRealTimers())

const event = (type: string, more: object = {}) =>
  Buffer.from(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`)
const words = (length: number) =>
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'x'.repeat(length) } })

it('tells once a second how much of the summary is written, never the summary', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const told: SynthAssistantEntry[] = []
  const opts = {
    ptySessionId: 's',
    onEntryUpdate: () => {},
    onSnapshot: (entry: SynthAssistantEntry) => told.push(entry),
  }
  const view = new LiveView(opts as unknown as NativeMitmOptions, undefined, true)
  const counts = () => told.map((entry) => entry.__compactionTokens)
  view.write(event('message_start', { message: { id: 'm', model: 'claude-opus-5-6', role: 'assistant', content: [] } }))
  view.write(event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }))
  expect(counts()).toEqual([0, 0])
  view.write(words(400))
  expect(counts()).toEqual([0, 0]) // within the second
  vi.setSystemTime(Date.now() + 1000)
  view.write(words(400))
  view.write(words(400))
  expect(counts()).toEqual([0, 0, 200])
  expect(told.every((entry) => entry.__compaction && !entry.message.content.length)).toBe(true)
})
