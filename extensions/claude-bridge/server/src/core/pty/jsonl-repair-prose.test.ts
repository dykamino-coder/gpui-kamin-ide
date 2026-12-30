import { expect, it } from 'vitest'
import { analyseWindow } from './jsonl-repair'

const prompt = { type: 'user', uuid: 'q', parentUuid: 'prior', message: { content: 'question' } }
const prior = {
  type: 'assistant',
  uuid: 'prior',
  message: { id: 'msg_prior', model: 'example', stop_reason: 'end_turn' },
}
const answer = (uuid: string, parentUuid: string, content: unknown) => ({
  type: 'assistant',
  uuid,
  parentUuid,
  message: { id: 'msg_one', model: 'example', content, stop_reason: null },
})
const call = { type: 'tool_use', id: 'pending', name: 'sample', input: {} }
const text = [{ type: 'text', text: 'The first line' }]
const encode = (...rows: unknown[]) => Buffer.from(rows.map((r) => JSON.stringify(r) + '\n').join(''))

it.each([text, 'Already written'].map((content) => ({ content })))(
  'leaves native prose byte for byte',
  async ({ content }) => {
    expect(await analyseWindow(encode(prior, prompt, answer('a', 'q', content)), 0)).toBeNull()
  },
)

it('does not let prose hide an earlier unfinished call or its result', async () => {
  const result = {
    type: 'user',
    uuid: 'r',
    parentUuid: 'call',
    message: { content: [{ type: 'tool_result', tool_use_id: 'pending' }] },
  }
  const file = encode(prior, prompt, answer('call', 'q', [call]), result, answer('a', 'r', text))
  const plan = await analyseWindow(file, 0)
  if (!plan || plan === 'grow') throw Error('expected a repair')
  const saved = Buffer.concat([file.subarray(0, plan.changeStart), plan.replacement])
  expect(saved).toEqual(encode(prior, prompt, answer('a', 'q', text)))
  expect(await analyseWindow(saved, 0)).toBeNull()
})
