// @vitest-environment jsdom
// Verifies cross-engine chat display parity (benchmark: Claude) for model
// badges, stop_reason/abort notices, user/tool URL images and attachments,
// and Antigravity MCP tool/widget names.
import { afterEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { serverPathVisible } from '../../signals/ui'
import { stripMcpPrefix } from '../../lib/mcp-tool-name'
import type { JsonlEntryData } from '../../types/jsonl'
import { AssistantEntry } from './AssistantEntry'
import { UserEntry } from './UserEntry'
import { ToolResultBlock } from './ToolResultBlock'
import { renderContentBlocks } from './ContentBlocks'
import { assistantHasVisibleContent } from '@kamin/bridge-client/chat-view'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  serverPathVisible.value = false
})

describe('cross-engine chat display parity', () => {
  it.each([
    { engine: undefined, model: 'claude-sonnet-4-6' },
    { engine: 'codex', model: 'gpt-5.5' },
    { engine: 'antigravity', model: 'gemini-3-pro' },
  ])('shows persisted message.model badge for $model', ({ engine, model }) => {
    serverPathVisible.value = true
    const entry: JsonlEntryData = {
      type: 'assistant',
      uuid: 'a-1',
      engine,
      message: { role: 'assistant', model, content: [{ type: 'text', text: 'hello' }] },
    }
    act(() => render(<AssistantEntry entry={entry} />, root))
    expect(root.querySelector('.entry-model')?.textContent).toContain(model)
  })

  it.each([
    [undefined, 'claude-opus-5-5', 'claude'],
    [undefined, 'gpt-6.3-astra', 'codex'],
    [undefined, 'gemini-4-neon-high', 'antigravity'],
    ['codex', 'custom-deployment', 'codex'],
    ['antigravity', 'gemini-4-carbon', 'antigravity'],
  ] as const)('identifies the answer from %s / %s without a role caption', (engine, model, expected) => {
    const entry: JsonlEntryData = { type: 'assistant', uuid: 'history', engine, message: { role: 'assistant', model, content: 'Hi' } }
    for (const visible of [false, true]) {
      serverPathVisible.value = visible
      act(() => render(<AssistantEntry entry={entry} />, root))
      const header = root.querySelector('.entry-header')!
      expect(header.querySelectorAll('[data-engine-icon]')).toHaveLength(1)
      expect(header.querySelector('.entry-role [data-engine-icon]')?.getAttribute('data-engine-icon')).toBe(expected)
      expect(header.textContent).not.toContain('Assistant')
      expect(header.textContent?.includes(model)).toBe(visible)
    }
  })

  it('shows the user message without an author icon or external header', () => {
    act(() => render(<UserEntry entry={{ type: 'user', uuid: 'u', message: { role: 'user', content: 'Hello' } }} />, root))
    expect(root.querySelector('[aria-label="User"]')).toBeNull()
    expect(root.querySelector('.entry-header')).toBeNull()
    expect(root.querySelector('.entry-text')?.textContent).toBe('Hello')
  })

  it('surfaces refusal, max_tokens and aborted-mid-stream badges even on empty content', () => {
    const refusal: JsonlEntryData = {
      type: 'assistant',
      uuid: 'a-ref',
      message: { role: 'assistant', stop_reason: 'refusal', content: [] },
    }
    expect(assistantHasVisibleContent(refusal)).toBe(true)
    act(() => render(<AssistantEntry entry={refusal} />, root))
    expect(root.querySelector('.entry-stop-notice')?.textContent).toContain('Refused by model')

    const aborted: JsonlEntryData = {
      type: 'assistant',
      uuid: 'a-abt',
      isAbortedMidStream: true,
      message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] },
    }
    act(() => render(<AssistantEntry entry={aborted} />, root))
    expect(root.querySelector('.entry-stop-notice')?.textContent).toContain('Aborted mid-stream')
  })

  it('renders user image and attachment blocks cleanly without dumping raw base64 JSON', () => {
    const entry: JsonlEntryData = {
      type: 'user',
      uuid: 'u-media',
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'url', url: 'data:image/png;base64,aGVsbG8=' } },
          { type: 'attachment', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } },
        ],
      },
    }
    act(() => render(<UserEntry entry={entry} />, root))
    expect(root.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=')
    expect(root.querySelector('.attachment-chip')?.textContent).toContain('application/pdf')
    expect(root.textContent).not.toContain('JVBERi0=')
    expect(root.textContent).not.toContain('"type":')
  })

  it('renders Codex URL images and Antigravity attachment chips in ToolResultBlock', () => {
    act(() =>
      render(
        <ToolResultBlock
          block={{
            type: 'tool_result',
            content: [
              { type: 'image', source: { type: 'url', url: 'data:image/png;base64,aGVsbG8=' } },
              { type: 'attachment', source: { type: 'base64', media_type: 'audio/mpeg', data: 'SUQz' } },
            ],
          }}
        />,
        root,
      ),
    )
    expect(root.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=')
    expect(root.querySelector('.attachment-chip')?.textContent).toContain('audio/mpeg')
    expect(root.textContent).not.toContain('SUQz')
  })

  it('strips canonical mcp__<server>__<tool> names across engines and renders ShowWidget as a widget', () => {
    expect(stripMcpPrefix('mcp__bridge__Edit')).toBe('Edit')
    expect(stripMcpPrefix('mcp__bridge__TaskCreate')).toBe('TaskCreate')
    expect(stripMcpPrefix('mcp__bridge__ShowWidget')).toBe('ShowWidget')
    expect(stripMcpPrefix('mcp__user-tools__ShowWidget')).toBe('ShowWidget')
    // Non-canonical raw prefixes are no longer handled by webview (server normalizes them).
    expect(stripMcpPrefix('mcp_bridge_Edit')).toBe('mcp_bridge_Edit')
    const blocks = renderContentBlocks([
      { type: 'tool_use', id: 'w1', name: 'mcp__bridge__ShowWidget', input: { html: '<p>ok</p>', title: 'Chart' } },
      { type: 'tool_use', id: 'w2', name: 'ShowWidget', input: { html: '<p>ok2</p>', title: 'Chart 2' } },
    ])
    expect(blocks).toHaveLength(2)
    expect((blocks[0] as any)?.type?.name).toBe('WidgetBlock')
    expect((blocks[1] as any)?.type?.name).toBe('WidgetBlock')
  })
})
