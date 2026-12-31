import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { LastMessage } from './last-message'

const user = (content: unknown) => ({ role: 'user', content })
const answer = { role: 'assistant', content: [{ type: 'text', text: 'done' }] }
const system = { role: 'system', content: 'a note' }

function read(body: Buffer, sizes: readonly number[] = [body.length]): unknown {
  const last = new LastMessage()
  for (let at = 0, i = 0; at < body.length; i++) {
    const size = sizes[i % sizes.length]!
    last.push(body.subarray(at, at + size))
    at += size
  }
  return last.read()
}
const json = (value: unknown) => Buffer.from(JSON.stringify(value))

/** What the whole body says, for comparison. */
function expected(body: Buffer): unknown {
  const { messages } = JSON.parse(body.toString()) as { messages: Array<{ role?: string } | null> }
  return messages.filter((message) => message?.role !== 'system').at(-1)
}

describe('the last message of a request', () => {
  it('is read from a body of many megabytes', () => {
    const history = Array.from({ length: 600 }, (_, i) => [
      user(`${i} ` + 'text "quoted" \\ '.repeat(500)),
      answer,
    ]).flat()
    const body = json({ model: 'm', messages: [...history, user('the question')], system: 'rules' })
    expect(body.length).toBeGreaterThan(5 * 1024 * 1024)
    expect(read(body, [65_536])).toEqual(user('the question'))
  })

  it('is the same wherever the body is cut', () => {
    const body = json({
      messages_note: 'x',
      metadata: { messages: [user('not this one')] },
      messages: [
        user('first'),
        { role: 'assistant', content: [{ type: 'tool_use', input: { messages: ['[{', '"system"'], path: 'C:\\' } }] },
        user([{ type: 'text', text: 'с кавычкой " и чертой \\\\ и \\" 🙂 {[}]' }]),
        system,
        { content: 'role comes last', role: 'system' },
      ],
      tools: [{ name: 'messages', input: [] }],
      stop: 'messages',
    })
    for (let size = 1; size < 90; size++) expect(read(body, [size]), `pieces of ${size}`).toEqual(expected(body))
    for (let cut = 1; cut < body.length; cut++) expect(read(body, [cut, body.length])).toEqual(expected(body))
  })

  it('keeps a user message that only speaks of a system', () => {
    const message = user([{ type: 'text', text: 'why "system"?' }, { type: 'system' }])
    expect(read(json({ messages: [message] }))).toEqual(message)
  })

  it('never goes back to an older question', () => {
    expect(read(json({ messages: [user('old'), answer] }))).toEqual(answer)
    for (const strange of [null, 7, 'text', ['list'], []])
      expect(read(json({ messages: [user('old'), strange] })), JSON.stringify(strange)).toBeUndefined()
    const large = user('x'.repeat(1024 * 1024))
    expect(read(json({ messages: [user('old'), large] }), [65_536])).toBeUndefined()
    expect(read(json({ messages: [large, user('new')] }), [65_536])).toEqual(user('new'))
  })

  it('says nothing about a body that is not whole or has no messages', () => {
    const body = json({ messages: [user('question')], system: 'rules' })
    for (let end = 0; end < body.length; end++) expect(read(body.subarray(0, end))).toBeUndefined()
    for (const other of [{}, { messages: [] }, { messages: 'text' }, [user('question')], { messages: [system] }])
      expect(read(json(other))).toBeUndefined()
  })

  it('takes the later of two lists, as JSON does', () => {
    expect(
      read(Buffer.from('{"messages":[{"role":"user","content":"a"}],"messages" : [ {"role":"user","content":"b"} ] }')),
    ).toEqual(user('b'))
    expect(read(Buffer.from('{"messages":[{"role":"user"}],"messages":null}'))).toBeUndefined()
  })
})
