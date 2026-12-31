import { text, upload, wire, writeAnswer } from './interrupted-wire.test-support'
import fs from 'node:fs'
import { expect, it } from 'vitest'
import { line, prose, reply, start, visible } from './interrupted-preview.test-support'
import { interruptedTurn } from './restart-notice'

const tail = ' The sentence on screen must survive. '.repeat(7) + 'The end.'

for (const protocol of [0, 1]) {
  it.each(['delta', 'abort', 'new block', 'completed', 'native', 'other request'])(
    'keeps the last visible words during disconnect (%s), protocol ' + protocol,
    async (mode) => {
      const { s, file } = start()
      s.engine = 'claude'
      s.streamProtocol = protocol
      const frames: string[] = []
      s.ws!.send = (raw: string) => {
        frames.push(raw)
      }
      const request = async (content: string) => {
        await upload(s, JSON.stringify({ messages: [{ role: 'user', content }] }), 'haiku')
        return wire.readers.shift()!
      }
      const reader = await request('ONE')
      const send = writeAnswer(reader, 1)
      const save = interruptedTurn(s, 'chat_closed', true)!
      const index = mode === 'new block' ? 1 : 0
      if (index) {
        send('content_block_stop', { index: 0 })
        send('content_block_start', { index, content_block: text('') })
      }
      send('content_block_delta', { index, delta: { type: 'text_delta', text: tail } })
      if (mode === 'completed') send('message_stop', {})
      else if (mode !== 'delta' || protocol === 0) reader.abort('client-closed', true)
      expect(frames.some((raw) => raw.includes(tail))).toBe(true)
      if (mode === 'native') fs.appendFileSync(file, line(reply('actual', 'q', 'official', 'end_turn', 'msg_1')))
      if (mode === 'other request') {
        const other = await request('TWO')
        writeAnswer(other, 1)
        other.abort('client-closed', true)
      }
      const original = fs.readFileSync(file)
      save()
      reader.abort('client-closed', true)
      expect(fs.readFileSync(file).equals(original)).toBe(true)
      for (let i = 0; i < 2; i++)
        expect(prose(visible(file))).toBe('whole' + (mode === 'native' ? 'official' : 'part 1' + tail))
    },
  )
}

it('keeps the last fitting delta if the draining reply crosses the preview limit', async () => {
  const { s, file } = start()
  s.engine = 'claude'
  s.streamProtocol = 1
  const frames: string[] = []
  s.ws!.send = (raw: string) => {
    frames.push(raw)
  }
  await upload(s, JSON.stringify({ messages: [{ role: 'user', content: 'ONE' }] }), 'haiku')
  const reader = wire.readers.shift()!
  const send = writeAnswer(reader, 1)
  const add = (text: string) => send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
  const chunk = 'a'.repeat(8188)
  for (let i = 0; i < 15; i++) add(chunk)
  const save = interruptedTurn(s, 'chat_closed', true)!
  add(chunk)
  const overflow = 'overflow'.repeat(30)
  add(overflow)
  reader.abort('client-closed', true)
  expect(frames.some((raw) => raw.includes(overflow))).toBe(true)
  save()
  const restored = prose(visible(file))
  expect(restored.length).toBe('whole'.length + 131014)
  expect(restored).toBe('wholepart 1' + chunk.repeat(16))
})
