// A streaming answer that quotes Bridge's hidden history block must not show
// the block while its closing tag has not arrived yet. The vnode tree is
// inspected directly (the suite has no DOM environment).
import { expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { AssistantEntry } from './AssistantEntry'
import { MessageActions } from './MessageActions'
import { TurnErrorNotice } from './TurnErrorNotice'
import { stripBridgeContext } from '../../utils/bridge-context'
import { withoutBridgeContextWhileStreaming } from '@kamin/bridge-submissions'

// The components are called as functions here, outside of a feed.
vi.mock('./chat-tab', async () => {
  const { activeTabId } = await import('../../signals/tabs')
  return { useChatTab: () => activeTabId.value }
})

const block = '<bridge-context>\nBridge note\n<conversation-history>\nUser: SECRET-HISTORY\n</conversation-history>\n</bridge-context>'
const answer = `Your message was:\n${block}\nDone.`

/** Every string a rendered row carries in its props (texts, copy payloads). */
function strings(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') out.push(node)
  else if (Array.isArray(node)) for (const n of node) strings(n, out)
  else if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props: Record<string, unknown> }).props
    if ('type' in node && node.type === MessageActions && typeof props.text === 'function') out.push(props.text())
    for (const v of Object.values(props)) strings(v, out)
  }
  return out
}

it('shows a provider limit as the turn-error notice only on a structured API failure and keeps the reset time', () => {
  const text = "You've hit your weekly limit · resets 7am (UTC)"
  const row = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } } as JsonlEntryData
  const failure = { ...row, isApiErrorMessage: true, error: 'rate_limit' }
  const notice = AssistantEntry({ entry: failure }) as { type: unknown; props: { text: string } }
  expect(notice.type).toBe(TurnErrorNotice)
  expect(notice.props.text).toBe(text)
  expect((AssistantEntry({ entry: row }) as { type: unknown }).type).not.toBe(TurnErrorNotice)
  expect(strings(AssistantEntry({ entry: { ...failure, isApiErrorMessage: false } }))).toContain(text)
})

it('a reply that talks about errors is a reply', () => {
  for (const text of ['The context window is 1M tokens.', 'Open Claude Bridge failed with a timeout: here is why.', 'API Error: 529 means overloaded.']) {
    const row = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } } as JsonlEntryData
    const shown = strings(AssistantEntry({ entry: row }))
    expect(shown).toContain(text)
    for (const badge of ['Claude CLI', 'Open Claude Bridge', 'Anthropic API']) expect(shown).not.toContain(badge)
  }
})
function stub(text: string): JsonlEntryData {
  return {
    type: 'assistant',
    uuid: 'stream-msg_1',
    __streaming: true,
    message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text }] },
  } as unknown as JsonlEntryData
}

it('renders the captured conversation help with an engine title, bounded height and no stripe', () => {
  const entry = {
    type: 'assistant', localCommand: true, localResponseKind: 'session-help',
    localResponseTitle: 'Claude � Session help',
    message: { role: 'assistant', content: '/my-project-command � Session command\n/help\nShift+Enter' },
  } as JsonlEntryData
  const card = AssistantEntry({ entry })!
  const shown = strings(card).join('\n')
  expect(shown).toContain('Claude � Session help')
  expect(shown).toContain('/my-project-command')
  expect(shown).toContain('max-height:320px;overflow:auto')
  expect(shown).not.toContain('Usage: claude')
  expect(card.props.style).not.toContain('border-left')
})

it('draws the answer to a side question as an answer, not as the output of a command', () => {
  const entry = {
    type: 'assistant', localCommand: true, localResponseTitle: 'Side question',
    message: { role: 'assistant', content: 'It is **small**.' },
  } as JsonlEntryData
  const shown = strings(AssistantEntry({ entry })).join('\n')
  expect(shown).toContain('Side question')
  expect(shown).not.toContain('max-height:320px')
  expect(strings(AssistantEntry({ entry: { ...entry, localResponseTitle: undefined } as never })).join('\n')).toContain('max-height:320px')
})
it('serializes image-only replies only when copy or save needs their text', () => {
  let serialized = 0
  const image = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'abcd' },
    toJSON() { serialized++; return { type: this.type, source: this.source } } }
  const entry: JsonlEntryData = { type: 'assistant', message: { role: 'assistant', content: [image] } }
  const card = AssistantEntry({ entry })
  expect(serialized).toBe(0)
  const payloads = strings(card)
  expect(serialized).toBe(1)
  expect(payloads).toContain(JSON.stringify([image], null, 2))
})

it('never shows the hidden block at any point of the stream', () => {
  for (let n = 1; n <= answer.length; n++) {
    const entry = stub(answer.slice(0, n))
    const shown = strings(AssistantEntry({ entry, toolResults: new Map() })).join('\n')
    expect(shown, `prefix ${String(n)}`).not.toContain('SECRET-HISTORY')
    expect(shown, `prefix ${String(n)}`).not.toContain('<bridge-c')
    // The stub keeps its raw text: deltas go on appending to it.
    expect((entry.message!.content as Array<{ text: string }>)[0]!.text).toBe(answer.slice(0, n))
  }
})

it('shows the text around the block once it is closed, as the stored answer does', () => {
  const settled = stub(answer)
  delete (settled as { __streaming?: unknown }).__streaming
  stripBridgeContext(settled)
  const stored = (settled.message!.content as Array<{ text: string }>)[0]!.text
  expect(withoutBridgeContextWhileStreaming(answer)).toBe(stored)
  expect(stored).not.toContain('SECRET-HISTORY')
  expect(stored.startsWith('Your message was:') && stored.endsWith('Done.')).toBe(true)
})

it('leaves an ordinary streaming answer untouched, without a copy per frame', () => {
  const entry = stub('a < b and 2 > 1')
  const text = strings(AssistantEntry({ entry, toolResults: new Map() })).join('\n')
  expect(text).toContain('a < b and 2 > 1')
  expect(withoutBridgeContextWhileStreaming('plain text')).toBe('plain text')
})
