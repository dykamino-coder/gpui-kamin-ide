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

it('keeps an unfinished answer with just its known cause after the next prompt', () => {
  const answer: ChatRow = {
    type: 'assistant', uuid: 'a', isAbortedMidStream: true,
    message: { role: 'assistant', id: 'msg_a', content: [{ type: 'text', text: '1. Seed' }] },
  }
  const rows = visible([prompt, answer, { ...cut, parentUuid: 'a' }, user('new', 'Go on')])
  expect(rows.map(row => row.uuid)).toEqual(['prompt', 'a', 'cut', 'new'])
  expect(rows[1]?.isAbortedMidStream).toBeFalsy()
  expect(answer.isAbortedMidStream).toBe(true)
})
