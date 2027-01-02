// Thinking is drawn as ordinary message text with a lightbulb marker: no
// "Thinking" label, no collapsed one-line teaser, nothing to expand. The
// vnode tree is inspected directly (the suite has no DOM environment).
import { expect, it, vi } from 'vitest'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { renderContentBlocks } from './ContentBlocks'
import { JsonlTextBlock } from './JsonlTextBlock'
import { ThinkingBlock, thoughtLabel } from './ThinkingBlock'
import { StepThinkingBlock } from './step-expansion'
import { contentWithThinkingDuration, joinAnswer, mergeAssistantEntriesByMessageId } from '@kamin/bridge-client/chat-view'
import { activeTabId } from '../../signals/tabs'
import { setThinkingExpanded, clearThinkingExpanded } from '../../signals/thinking-display'

// The components are called as functions here, outside of a feed.
vi.mock('./chat-tab', async () => {
  const { activeTabId } = await import('../../signals/tabs')
  return { useChatTab: () => activeTabId.value }
})

interface VNodeLike { type: unknown; props: Record<string, unknown> & { children?: unknown } }

function kids(node: VNodeLike): VNodeLike[] {
  const c = node.props.children
  return (Array.isArray(c) ? c : [c]).filter((k): k is VNodeLike => !!k && typeof k === 'object')
}

const LONG = Array.from({ length: 400 }, (_, i) => `Synthetic reasoning line ${String(i)} with **markdown**.`).join('\n')

it('follows the native thinking preference without inventing a duration', () => {
  activeTabId.value = 'native-thinking'
  setThinkingExpanded('native-thinking', true)
  expect((ThinkingBlock({ thinking: 'Native text', expanded: false }) as unknown as VNodeLike).props.open).toBe(true)
  setThinkingExpanded('native-thinking', false)
  expect((ThinkingBlock({ thinking: 'Native text', expanded: true }) as unknown as VNodeLike).props.open).toBe(false)
  expect(thoughtLabel()).toBe('thought')
  clearThinkingExpanded('native-thinking')
  activeTabId.value = null
})

it('folds the thinking under a brain row and keeps the full text inside through the assistant text renderer', () => {
  const node = ThinkingBlock({ thinking: LONG, durationMs: 4400 }) as unknown as VNodeLike
  // A native fold, closed until the reader opens it.
  expect(node.type).toBe('details')
  expect(node.props.class).toBe('block-thinking thinking-fold')
  expect(node.props.open).toBeUndefined()
  const [summary, body, ...rest] = kids(node)
  expect(rest).toHaveLength(0)
  expect(summary!.type).toBe('summary')
  const [mark, note] = kids(summary!)
  expect(mark!.type).toBe('i')
  expect(String(mark!.props.class)).toContain('fa-brain')
  expect(mark!.props['aria-label']).toBe('Thinking')
  expect(note!.props.children).toBe('thought 4 s')
  // Same component as assistant prose, whole text, no preview slicing.
  expect(body!.type).toBe(JsonlTextBlock)
  expect(body!.props.text).toBe(LONG)
})
it('marks a signature-only thinking block with "thought N s" instead of drawing nothing (INC-2026-0098)', () => {
  const node = ThinkingBlock({ thinking: '', durationMs: 4400 }) as unknown as VNodeLike
  expect(node.props.class).toBe('block-thinking thinking-hidden')
  const [mark, note] = kids(node)
  expect(String(mark!.props.class)).toContain('fa-brain')
  expect(note!.props.children).toBe('thought 4 s')
  const blank = ThinkingBlock({ thinking: ' \n\t' }) as unknown as VNodeLike
  expect(kids(blank)[1]!.props.children).toBe('thought')
  expect(thoughtLabel(200)).toBe('thought 1 s')
  // Still streaming: the text may just not have arrived yet.
  expect(ThinkingBlock({ thinking: '', isStreaming: true })).toBeNull()
})

it('keeps each thinking row\'s duration on its block through the message merges', () => {
  const rows = [
    { type: 'assistant', uuid: 'a', thinkingDurationMs: 7000, message: { id: 'm', content: [{ type: 'thinking', thinking: '', signature: 's' }] } },
    { type: 'assistant', uuid: 'b', message: { id: 'm', content: [{ type: 'text', text: 'answer' }] } },
  ] as unknown as JsonlEntryData[]
  const merged = mergeAssistantEntriesByMessageId(rows)
  expect(merged).toHaveLength(1)
  const blocks = contentWithThinkingDuration(merged[0]!)
  expect(blocks[0]!.durationMs).toBe(7000)
  const [first] = renderContentBlocks(blocks) as unknown as VNodeLike[]
  expect(first!.props.durationMs).toBe(7000)
  expect((rows[0]!.message!.content as ContentBlock[])[0]!.durationMs).toBeUndefined()
  const folded = joinAnswer(rows[0]!, rows[1]!)
  expect((folded.message!.content as ContentBlock[])[0]!.durationMs).toBe(7000)
})

it('streams only the active thinking block and keeps finished ones static', () => {
  const content = [
    { type: 'thinking', thinking: 'first thought' },
    { type: 'thinking', thinking: 'growing thought' },
  ] as ContentBlock[]
  const live = renderContentBlocks(content, undefined, 1) as unknown as VNodeLike[]
  expect(live.map((n) => n.type)).toEqual([StepThinkingBlock, StepThinkingBlock])
  expect(live.map((n) => n.props.isStreaming)).toEqual([false, true])
  const restored = renderContentBlocks(content) as unknown as VNodeLike[]
  expect(restored.map((n) => n.props.isStreaming)).toEqual([false, false])
  const streamed = ThinkingBlock({ thinking: 'growing thought', isStreaming: true }) as unknown as VNodeLike
  expect(kids(streamed)[1]!.props.isStreaming).toBe(true)
  expect(kids(kids(streamed)[0]!)[1]!.props.children).toBe('thinking…')
})

it('keeps the compact fallback for redacted thinking instead of a thinking row', () => {
  const content = [{ type: 'redacted_thinking', data: 'opaque' }] as unknown as ContentBlock[]
  const [node] = renderContentBlocks(content) as unknown as VNodeLike[]
  expect(node!.type).toBe('div')
  expect(node!.props.class).toBe('unknown-block')
})
