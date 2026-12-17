// @vitest-environment jsdom
// Every block kind of the transcript model (@kamin/bridge-contracts/jsonl-types),
// built as the server types it, shows in the chat. The table is keyed by the
// model's kinds: a kind added to the model does not compile here until it has
// a case, so no block the server sends can fall out of the view unnoticed.
import { afterEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { ContentBlock as ModelBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { ContentBlock } from '../../types/jsonl'
import { renderContentBlocks } from './ContentBlocks'
import { UserEntry } from './UserEntry'
import type { JsonlEntryData } from '../../types/jsonl'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))

const PNG = 'aGVsbG8='

type Case<K extends ModelBlock['type']> = { block: Extract<ModelBlock, { type: K }>; shows: (view: HTMLElement) => void }
const cases: { [K in ModelBlock['type']]: Case<K>[] } = {
  text: [{ block: { type: 'text', text: 'The answer is 42.' }, shows: (view) => expect(view.textContent).toContain('The answer is 42.') }],
  thinking: [{
    block: { type: 'thinking', thinking: 'weighing the options' },
    shows: (view) => expect(view.querySelector('.thinking-block, [class*="thinking"]')).not.toBeNull(),
  }],
  redacted_thinking: [{
    block: { type: 'redacted_thinking', data: 'EuYBCkQYAiJA' },
    shows: (view) => {
      expect(view.textContent).toContain('redacted thinking')
      expect(view.textContent).not.toContain('EuYBCkQYAiJA')
    },
  }],
  tool_use: [{
    block: { type: 'tool_use', id: 'call-1', name: 'Read', input: { file_path: '/src/main.ts' } },
    shows: (view) => expect(view.textContent).toContain('Read'),
  }],
  tool_result: [{
    block: { type: 'tool_result', tool_use_id: 'call-1', content: 'file contents here' },
    shows: (view) => {
      // A result opens on demand: its header names it, the body shows when opened.
      expect(view.textContent).toContain('18 chars')
      act(() => (view.querySelector('.result-header') as HTMLElement).click())
      expect(view.querySelector('.result-body')?.textContent).toContain('file contents here')
    },
  }],
  image: [
    {
      block: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
      shows: (view) => {
        expect(view.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`)
        expect(view.textContent).not.toContain(PNG)
      },
    },
    {
      // A picture named by URL is never fetched by the page: the chat names it.
      block: { type: 'image', source: { type: 'url', url: 'https://example.invalid/pixel.png' } },
      shows: (view) => {
        expect(view.querySelector('img')).toBeNull()
        expect(view.textContent).toContain('https://example.invalid/pixel.png')
      },
    },
  ],
  attachment: [
    {
      block: { type: 'attachment', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLjQ=' } },
      shows: (view) => {
        expect(view.textContent).toContain('application/pdf')
        expect(view.textContent).not.toContain('JVBERi0xLjQ=')
      },
    },
    {
      block: { type: 'attachment', source: { type: 'url', url: 'https://example.invalid/report.pdf' } },
      shows: (view) => expect(view.textContent).toContain('https://example.invalid/report.pdf'),
    },
    {
      // An attachment that is a picture shows as the picture.
      block: { type: 'attachment', source: { type: 'base64', media_type: 'image/png', data: PNG } },
      shows: (view) => expect(view.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`),
    },
  ],
  tool_reference: [{
    block: { type: 'tool_reference', tool_name: 'WebSearch' },
    shows: (view) => expect(view.textContent).toContain('WebSearch'),
  }],
}

/** What the server sends: a model record whose message carries the block. */
function serverRecord(block: ModelBlock): JsonlEntry {
  return { type: 'assistant', uuid: 'u1', message: { role: 'assistant', content: [block] } }
}

function show(record: JsonlEntry): HTMLElement {
  // The renderer reads the model's record as it arrives, without a conversion.
  const content = record.message!.content as ContentBlock[]
  act(() => render(<div>{renderContentBlocks(content)}</div>, root))
  return root
}

describe('the chat shows every block kind the server sends', () => {
  const all = Object.entries(cases).flatMap(([kind, list]) => (list as Case<ModelBlock['type']>[]).map((c, n) => [`${kind} #${n + 1}`, c] as const))
  it.each(all)('%s', (_name, { block, shows }) => {
    const view = show(serverRecord(block))
    shows(view)
    expect(view.textContent).not.toContain('"type":')
  })

  it('a user message shows its text, pictures and files as the server sends them', () => {
    const record: JsonlEntry = { type: 'user', uuid: 'u2', message: { role: 'user', content: [
      { type: 'text', text: 'see the screenshot and the report' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
      { type: 'attachment', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLjQ=' } },
    ] } }
    act(() => render(<UserEntry entry={record as JsonlEntryData} />, root))
    expect(root.textContent).toContain('see the screenshot and the report')
    expect(root.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`)
    expect(root.querySelector('.attachment-chip')?.textContent).toContain('application/pdf')
    expect(root.textContent).not.toContain('JVBERi0xLjQ=')
  })

  it('a kind the model does not name yet still shows, by its shape', () => {
    const future = { type: 'web_search_result', text: 'three results found' } as unknown as ModelBlock
    const view = show(serverRecord(future))
    expect(view.textContent).toContain('web_search_result')
    expect(view.textContent).toContain('three results found')
  })
})
