import { expect, it } from 'vitest'
import { CodexSubmissionRows } from './codex-submission-rows'

const turn = { threadId: 'chat', turnId: 'turn', at: 1 }
const request = (clientUserMessageId?: string) =>
  ({ ...turn, kind: 'turn.requestAccepted', requestedEffort: null, clientUserMessageId }) as const
const row = (id: string) => ({ ...turn, kind: 'message.user', id, text: 'same' }) as const

it('isolates overlapping threads and turns even when user items arrive first', () => {
  const rows = new CodexSubmissionRows()
  expect(rows.observe(row('early'), true)).toBeUndefined()
  expect(rows.observe({ ...request('other'), threadId: 'elsewhere' }, true)).toBeUndefined()
  expect(rows.observe({ ...request('later'), turnId: 'later' }, true)).toBeUndefined()
  expect(rows.observe(request('start'), true)).toEqual({ id: 'start', uuid: 'early' })
})

it('accounts for untracked starts, repeated notifications and failed appends before a steer', () => {
  const rows = new CodexSubmissionRows()
  rows.observe(request(), true)
  rows.observe(request('failed'), true)
  rows.observe(request('steer'), true)
  expect(rows.observe(row('start'), true)).toBeUndefined()
  expect(rows.observe(row('start'), true)).toBeUndefined()
  expect(rows.observe(row('lost'), false)).toBeUndefined()
  expect(rows.observe(row('saved'), true)).toEqual({ id: 'steer', uuid: 'saved' })
  expect(rows.observe(request('steer'), true)).toBeUndefined()
  expect(rows.observe(row('saved'), true)).toBeUndefined()
})

it('expires unmatched requests from old turns', () => {
  const rows = new CodexSubmissionRows()
  for (let i = 0; i < 40; i++) rows.observe({ ...request('old'), turnId: String(i) }, true)
  expect(rows.observe({ ...row('late'), turnId: '0' }, true)).toBeUndefined()
})
