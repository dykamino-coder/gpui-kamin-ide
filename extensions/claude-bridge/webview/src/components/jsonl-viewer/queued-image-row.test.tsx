// @vitest-environment jsdom
// The row of Claude Code 2.1.354 for a picture pasted into its console during a turn.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { isVisibleAttachment } from '@kamin/bridge-client/chat-view'
import { appendJsonlEntries, getJsonlEntries, prependJsonlEntries, replaceWindowWithSegment } from '../../signals/jsonl'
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

for (const ingest of [appendJsonlEntries, prependJsonlEntries, replaceWindowWithSegment]) {
  it.each(['pdf', 'png', 'pdf png', 'literal'])('shows only the queued message and its %s uploads via ' + ingest.name, types => {
    const tab = ingest.name + types
    const literal = types === 'literal'
    const typed = literal ? 'Explain the opening tag <bridge-context> in my document' : 'please check'
    const attachments = (literal ? 'pdf' : types).split(' ').map((ext, i) => {
      const name = 'example.' + ext
      const path = '/work/.bridge-uploads/bridge-upload-' + String(i).repeat(64) + '/payload/' + name
      return { name, path, ext }
    })
    const manifest = JSON.stringify({ owner: 'chat', id: 'm', attachments })
    const block = `<bridge-context>\nBridge uploads v1 ${manifest}\n</bridge-context>`
    const body = [typed, ...attachments.map(a => a.path)].join('\n')
    const text = `${body}\n\n<!-- bridge-context hmac=${'b'.repeat(64)} length=${block.length} -->\n${block}`
    const origin = { kind: 'plugin', name: 'kamin-bridge', asUser: true }
    const prompt = types.includes(' ') ? [{ type: 'text', text }] : text
    ingest(tab, [{
      type: 'attachment', uuid: 'q', parentUuid: null, attachmentKinds: attachments.map(() => 'file'),
      attachment: { type: 'queued_command', commandMode: 'prompt', origin, source_uuid: 'm', prompt },
    } as JsonlEntryData])
    const stored = getJsonlEntries(tab)[0]!
    const row = draw(stored)
    expect(row.textContent).toContain(typed)
    expect(row.textContent).not.toMatch(/hmac=|Bridge uploads|\.bridge-uploads/)
    expect(stored.attachment?.prompt).toEqual(Array.isArray(prompt) ? [{ type: 'text', text: body }] : body)
    for (const { name, ext } of attachments) {
      const selector = ext === 'png' ? '.history-image[title]' : '.user-attachment-chip[data-tooltip]'
      expect(row.querySelector(selector)?.getAttribute(ext === 'png' ? 'title' : 'data-tooltip')).toBe(name)
    }
  })
}
