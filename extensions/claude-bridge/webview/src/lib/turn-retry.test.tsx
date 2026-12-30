// @vitest-environment jsdom
// A turn cut by a server restart offers its message again, once, on a click:
// never by itself, and not after the chat has moved on.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { TurnErrorNotice } from '../components/jsonl-viewer/TurnErrorNotice'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { receiveSubmission, submissions } from '../signals/submissions'
import { activeTabId } from '../signals/tabs'
import type { JsonlEntryData } from '../types/jsonl'

const submitText = vi.hoisted(() => vi.fn())
vi.mock('../hooks/useBridge', () => ({ useBridge: () => ({ submitText }) }))

const row = (type: string, uuid: string, content: unknown) =>
  ({ type, uuid, message: { role: type, content }, timestamp: '2026-12-23T10:00:00.000Z' }) as unknown as JsonlEntryData
const draft = { text: 'run the build', attachments: [{ path: '/tmp/a.png', name: 'a.png', ext: 'png' }] }
const notice = {
  type: 'system', subtype: 'turn_interrupted', level: 'error', uuid: 'n1', timestamp: '2026-12-23T10:01:00.000Z',
  content: 'The Bridge server restarted, so this turn was interrupted.',
  retry: { uuids: ['u1'], text: 'run the build\n/tmp/a.png', draft },
} as unknown as JsonlEntryData
const cut = [row('user', 'u1', 'run the build'), row('assistant', 'a1', [{ type: 'text', text: 'Building' }]), notice]

const root = document.createElement('div')
const show = (rows: JsonlEntryData[], entry = notice) => act(() => {
  jsonlEntriesByTab.value = new Map([['tab', rows]])
  render(<TurnErrorNotice entry={entry} text="" />, root)
})
const button = () => root.querySelector<HTMLButtonElement>('button')

beforeEach(() => { activeTabId.value = 'tab' })
afterEach(() => { act(() => render(null, root)); submissions.value = new Map(); jsonlEntriesByTab.value = new Map(); submitText.mockClear() })

it('offers Retry through an engine stop, but never through a submitted quote of one', () => {
  const aborted = row('user', 'marker', '<turn_aborted>interrupted</turn_aborted>')
  show([cut[0]!, aborted, notice])
  expect(button()?.textContent).toBe('Retry')
  show([cut[0]!, { ...aborted, submissionId: 'actual-input' }, notice])
  expect(button()).toBeNull()
  expect(submitText).not.toHaveBeenCalled()
})

it('sends the message of the cut turn with its attachments on a click, once', () => {
  show(cut)
  expect(submitText).not.toHaveBeenCalled()
  expect(button()?.textContent).toBe('Retry')
  act(() => button()!.click())
  expect(submitText).toHaveBeenCalledTimes(1)
  expect(submitText.mock.calls[0]!.slice(0, 2)).toEqual(['tab', notice.retry!.text])
  expect(submitText.mock.calls[0]![3]).toMatchObject({ text: draft.text, attachments: [{ path: '/tmp/a.png' }] })
  // The new message is on its way: nothing to retry or to ask for any more.
  expect(button()).toBeNull()
  expect(root.textContent).toContain(notice.content)
  expect(root.textContent).not.toContain('Send a message')
})

it('is not offered after the user wrote again, for another turn, or without the message', () => {
  show([...cut, row('user', 'u2', 'never mind'), row('assistant', 'a2', [{ type: 'text', text: 'Fine' }])])
  expect(button()).toBeNull()
  expect(root.textContent).not.toContain('Send a message')
  // The cut turn answered a line typed in the console, not the message Bridge delivered.
  show([row('user', 'u1', 'run the build'), row('user', 'u9', 'typed in the console'), notice])
  expect(button()).toBeNull()
  const { retry: _retry, ...plain } = notice
  show(cut, plain as JsonlEntryData)
  expect(button()).toBeNull()
  expect(root.textContent).toContain('Send a message to try again.')
})

it('stays while a message that waited behind the cut turn is unconfirmed', () => {
  receiveSubmission('tab', { id: 'waited', text: 'and then test', state: 'uncertain', createdAt: Date.parse('2026-12-23T10:00:30.000Z') })
  show(cut)
  expect(button()?.textContent).toBe('Retry')
  expect(submitText).not.toHaveBeenCalled()
})
