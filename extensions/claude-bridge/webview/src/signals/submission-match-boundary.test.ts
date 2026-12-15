import { expect, it } from 'vitest'
import { matchSubmissionQueue } from '../../../server/packages/submission-contract/index'

const item = { id: 'one', afterOrd: 0, enqueuedAt: 1, content: 'hello' }
const row = { type: 'user', uuid: 'stored', _ord: 1, message: { content: 'hello' } }

it.each([{ agentId: 'a' }, { subagentId: 'b' }, { isMeta: true }, { isSidechain: true }])(
  'does not settle the main queue with a child or hidden record %o', flags => {
    const other = { ...row, ...flags, uuid: 'other' }
    expect(matchSubmissionQueue([item], [other, row])).toEqual([{ item, entry: row }])
  },
)
