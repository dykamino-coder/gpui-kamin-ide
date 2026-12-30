import { expect, it } from 'vitest'
import { RenderModels, type ChatRow, turnRetry } from '../../chat-view.js'

const user = (uuid: string, content: string): ChatRow => ({ uuid, type: 'user', message: { role: 'user', content } })
const prompt = user('prompt', 'Check the result')
const cut: ChatRow = {
  uuid: 'cut', type: 'system', subtype: 'turn_interrupted', level: 'error',
  content: 'The app was closed, so this turn was interrupted.',
  retry: { uuids: ['prompt'], text: 'Check the result' },
}
const stop: ChatRow = { type: 'system', uuid: 'stop', interruptedByUser: true, content: 'Interrupted by user' }
const visible = (rows: ChatRow[]) => new RenderModels().get('one', rows, [], 0, 1).visibleMerged

it.each([
  stop, user('cli', '[Request interrupted by user]'), user('abort', '<turn_aborted>cancelled</turn_aborted>'),
])('only shows the known cause when the app stopped a turn with marker $uuid', marker => {
  const rows = [prompt, marker, { type: 'last-prompt', uuid: 'meta' }, { ...cut, parentUuid: 'meta' }]
  expect(visible(rows).map(row => row.uuid)).toEqual(['prompt', 'cut'])
  expect(visible(rows)[0]?.interruptedByUser).toBeFalsy()
  expect(turnRetry(cut, rows)).toBe(cut.retry)
  expect(rows[1]).toBe(marker)
})

it('keeps a real earlier stop and a message quoting a marker', () => {
  const quote = { ...user('quote', '[Request interrupted by user]'), submissionId: 'sent' }
  expect(visible([user('first', 'Earlier'), stop, prompt, quote, cut]).map(row => row.uuid))
    .toEqual(['first', 'stop', 'prompt', 'quote', 'cut'])
})

it('only retries a confirmed turn with the matching prompt still in view', () => {
  expect(turnRetry(cut, [prompt, stop, cut])).toBe(cut.retry)
  expect(turnRetry(cut, [stop, cut])).toBeNull()
  expect(turnRetry(cut, [prompt, cut, user('new', 'Continue')])).toBeNull()
})

const preview: ChatRow = {
  ...cut, parentUuid: 'prompt', interruptedPreview: { question: 'prompt', id: 'msg_one', text: '1. First\n2. Last' },
}
const reply: ChatRow = {
  type: 'assistant', uuid: 'prefix', parentUuid: 'prompt',
  message: { role: 'assistant', id: 'msg_one', content: [{ type: 'text', text: '1. First' }] },
}
it('does not show an orphan, a second copy or a superseded preview', () => {
  expect(visible([preview])).toEqual([preview])
  expect(visible([prompt, user('other', 'Else'), preview])).toHaveLength(3)
  const revision = { ...reply, message: { ...reply.message, content: 'A final answer', stop_reason: 'end_turn' } }
  expect(visible([prompt, preview, revision]).filter(r => r.type === 'assistant')).toEqual([revision])
  const shown = visible([prompt, preview])
  expect(shown.map(r => r.type)).toEqual(['user', 'assistant', 'system'])
  expect(shown[1]?.__streaming).toBeFalsy()
})

it('accepts a late retry under a new id and scopes the check to that question', () => {
  const final = { ...reply, message: { ...reply.message, id: 'replacement', stop_reason: 'end_turn' } }
  expect(visible([prompt, preview, final]).filter(r => r.type === 'assistant')).toEqual([final])
  expect(visible([prompt, final, preview]).filter(r => r.type === 'assistant')).toEqual([final])
  const next = { ...user('next', 'Next'), parentUuid: 'prompt' }
  const shown = visible([prompt, preview, next, { ...final, parentUuid: 'next' }])
  expect(shown.map(r => r.uuid)).toEqual(['prompt', 'preview-cut', 'cut', 'next', 'prefix'])
})

it('keeps a paused local row and the notice in their original positions', () => {
  const paused = { ...reply, __streaming: false }
  for (const rows of [[prompt, preview, paused], [prompt, paused, preview]]) {
    expect(visible(rows).map(r => r.uuid)).toEqual(rows.map(r => r.uuid))
    expect(turnRetry(preview, rows)).toBe(cut.retry)
  }
})
