// @vitest-environment jsdom
// The row of Claude Code 2.1.354 for a picture pasted into its console during a turn.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { isVisibleAttachment } from '@kamin/bridge-client/chat-view'
import { prepareJsonlRow } from './JsonlEntry'
import type { JsonlEntryData } from '../../types/jsonl'

const content = [
  { type: 'text', text: '[Image #1] what is in it' },
  { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
]
const draw = (entry: object): HTMLElement => {
  const root = document.createElement('div')
  act(() => render(<div>{prepareJsonlRow({ entry: entry as JsonlEntryData })!()}</div>, root))
  return root
}

it('draws a message with a picture given to a running turn as any message of the person', () => {
  const said = { type: 'attachment', uuid: 'q', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: content } }
  expect(isVisibleAttachment(said as never)).toBe(true)
  const row = draw(said)
  expect(row.querySelector('.user-message')).not.toBeNull()
  expect(row.textContent).toContain('what is in it')
  expect(row.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
  expect(row.innerHTML).toBe(draw({ type: 'user', uuid: 'q', message: { role: 'user', content } }).innerHTML)
})
