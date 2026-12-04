// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { buildToolResultMap } from '../../lib/tool-result-cache'
import type { JsonlEntryData } from '../../types/jsonl'
import { ToolResultBlock } from './ToolResultBlock'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))

describe('tool results through the shared history cache', () => {
  it.each([
    { name: 'text', content: [{ type: 'text', text: 'read file' }], image: false, ref: false },
    { name: 'image', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }], image: true, ref: false },
    { name: 'text and image', content: [{ type: 'text', text: 'read file' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }], image: true, ref: false },
    { name: 'tool reference', content: [{ type: 'text', text: 'read file' }, { type: 'tool_reference', tool_name: 'Read' }], image: false, ref: true },
  ])('renders $name without exposing structured JSON', ({ content, image, ref }) => {
    const entry = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content }] } } as unknown as JsonlEntryData
    const result = buildToolResultMap([entry]).get('read')!
    act(() => render(<ToolResultBlock block={{ type: 'tool_result', content: result.content }} />, root))
    expect(root.querySelectorAll('img')).toHaveLength(image ? 1 : 0)
    if (image) expect(root.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=')
    if (ref) expect(root.textContent).toContain('Read')
    expect(root.textContent).not.toContain('aGVsbG8=')
    expect(root.textContent).not.toContain('"type":')
    if (!image && !ref) expect(result.content).toBe('read file')
  })
})
