import { expect, it } from 'vitest'
import { leanEntries } from './jsonl-projection'
import { thinkingKind } from './thinking-kind'

const field = (number: number, bytes: Buffer) => {
  const length = bytes.length < 128 ? [bytes.length] : [(bytes.length & 127) | 128, bytes.length >> 7]
  return Buffer.concat([Buffer.from([number * 8 + 2, ...length]), bytes])
}
const number = (id: number, value: number) => Buffer.from([id * 8, value])
/** The shape of a signature of CLI 2.1.328-2.1.354, with zeros for the sealed part. */
const signature = (kind: string) => {
  const head = Buffer.concat([number(1, 20), number(3, 2), number(7, 1), field(8, Buffer.from(kind))])
  const sealed = [field(2, Buffer.alloc(12)), field(5, Buffer.alloc(900))]
  return Buffer.concat([number(1, 4), field(2, Buffer.concat([field(1, head), ...sealed])), number(3, 1)]).toString(
    'base64',
  )
}

it('reads the kind of a block from the head of its signature', () => {
  expect(thinkingKind(signature('narration'))).toBe('narration')
  expect(thinkingKind(signature('thinking'))).toBe('thinking')
})

it.each([
  undefined,
  '',
  'sig',
  'AAAA',
  'EgA=',
  signature('narration').slice(0, 12),
  Buffer.alloc(400, 255).toString('base64'),
])('takes a signature of another shape for ordinary thinking (%#)', (value) => {
  expect(thinkingKind(value)).not.toBe('narration')
})

it('tells the chat which blocks are notes and does not send the signature', () => {
  const block = (kind: string) => ({ type: 'thinking', thinking: kind, signature: signature(kind) })
  const entry = { type: 'assistant', message: { role: 'assistant', content: [block('thinking'), block('narration')] } }
  const [lean] = leanEntries([entry]) as Array<typeof entry>
  expect(lean!.message.content).toEqual([
    { type: 'thinking', thinking: 'thinking' },
    { type: 'thinking', thinking: 'narration', narration: true },
  ])
})
