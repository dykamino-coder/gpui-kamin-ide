import { upload, wire } from './interrupted-wire.test-support'
import fs from 'node:fs'
import { expect, it } from 'vitest'
import { line, prompt, prose, read, start, visible } from './interrupted-preview.test-support'
import { publishSubmission } from './submission-receipts'
import { repairJsonlTail } from './jsonl-repair'
import { interruptedTurn } from './restart-notice'
import { holdInterruptedWords } from './stream-delivery'

const tag = '<system-reminder>context</system-reminder>'
const wrapped = tag + '\nONE'

for (const protocol of [0, 1]) {
  it.each([
    'same',
    'advance',
    'fork',
    'no question',
    'during dispatch',
    'old retry',
    'tool',
    'long chat',
    'too big',
    'blocks',
    'merged',
    'wrapped blocks',
    'opaque',
    'literal retry',
    'literal question',
    'broken wrapper',
    'two messages',
    'embedded',
    'system tail',
    'assistant then system',
    'tool then system',
    'different user then system',
    'identical',
  ])('binds a delayed first frame to its own request, protocol ' + protocol + ' (%s)', async (mode) => {
    const { file, s } = start()
    s.streamProtocol = protocol
    s.engine = 'claude'
    const dispatch = (content: string) => {
      const cases: Record<string, unknown> = {
        merged: wrapped,
        'wrapped blocks': [
          { type: 'text', text: '\n' + tag + '\n' },
          { type: 'text', text: content + '\r\n' + tag },
        ],
        opaque: [
          { type: 'text', text: 'x'.repeat(108) },
          { type: 'text', text: content },
        ],
        'literal retry': wrapped,
        'broken wrapper': '<system-reminder>missing end\n' + content,
        'two messages': [
          { type: 'text', text: tag + '\nOTHER\n' + tag },
          { type: 'text', text: content },
        ],
        embedded: 'O' + tag + 'NE',
        'too big': '<system-reminder>' + 'x'.repeat(1024 * 1024) + '</system-reminder>\n' + content,
      }
      const value =
        cases[mode] ??
        (mode === 'blocks'
          ? [
              { type: 'text', text: '<system-reminder>context</system-reminder>' },
              { type: 'text', text: content, cache_control: { type: 'ephemeral' } },
            ]
          : mode === 'tool'
            ? [{ type: 'tool_result', content }]
            : content)
      const body = JSON.stringify({
        system: '',
        messages: [
          ...(mode === 'long chat' ? Array(3).fill({ role: 'user', content: 'x'.repeat(1024 * 1024) }) : []),
          { role: 'user', content: value },
          ...(mode === 'assistant then system' ? [{ role: 'assistant', content: 'another reply' }] : []),
          ...(mode === 'tool then system' ? [{ role: 'user', content: [{ type: 'tool_result', content }] }] : []),
          ...(mode === 'different user then system' ? [{ role: 'user', content: 'another question' }] : []),
          ...(mode.includes('system')
            ? [
                { role: 'system', content: 'mode' },
                { role: 'system', content: 'usage' },
              ]
            : []),
        ],
      })
      return upload(s, body)
    }
    const publish = (uuid: string, text: string, createdAt: number) =>
      publishSubmission(s, { id: 'sent-' + uuid, text, state: 'read', uuid, createdAt })
    if (mode === 'identical') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('prior', 'ONE'))
    if (mode === 'literal retry' || mode === 'literal question') {
      const rows = read(file)
      rows[mode === 'literal retry' ? 0 : 2]!.message!.content = wrapped
      fs.writeFileSync(file, rows.map(line).join(''))
    }
    const original = fs.readFileSync(file)
    publish('q', 'ONE', 1)
    if (mode === 'no question') fs.writeFileSync(file, '')
    const advance = () => {
      fs.appendFileSync(file, line(prompt('r', mode === 'fork' ? 'a' : 'q', 'TWO')))
      publish('r', 'TWO', 2)
    }
    if (mode === 'old retry') advance()
    const pending = dispatch('ONE')
    if (mode !== 'during dispatch') await pending
    if (mode === 'no question') fs.writeFileSync(file, original)
    const advanced = ['advance', 'fork', 'during dispatch', 'old retry'].includes(mode)
    if (advanced && mode !== 'old retry') advance()
    await pending
    const reader = wire.readers.shift()!
    if (advanced) {
      // A second request on the same proxy must not replace the first one's binding.
      await dispatch('TWO')
      wire.readers.shift()!.abort('cancel', true)
    }
    const send = (type: string, event: object) =>
      reader.write(Buffer.from('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...event }) + '\n\n'))
    send('message_start', { message: { id: 'msg_fresh', role: 'assistant', model: 'sonnet', content: [] } })
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'reply to ONE' } })
    expect(reader.events).toBe(3)
    const eligible = [
      'same',
      'long chat',
      'blocks',
      'system tail',
      'merged',
      'wrapped blocks',
      'literal retry',
      'identical',
    ].includes(mode)
    if (eligible) expect(holdInterruptedWords(s)?.()?.text).toBe('reply to ONE')
    const before = fs.readFileSync(file)
    interruptedTurn(s, 'app_closed', true)!()
    reader.abort('cancel', true)
    expect(fs.readFileSync(file)).toEqual(before)
    function check() {
      const rows = visible(file)
      expect(prose(rows).includes('reply to ONE')).toBe(eligible)
      expect(rows.find((row) => row.subtype === 'turn_interrupted')).toMatchObject({
        parentUuid: advanced ? 'r' : 'q',
        reason: 'app_closed',
        retry: { text: advanced ? 'TWO' : 'ONE' },
      })
    }
    check()
    await repairJsonlTail(file)
    check()
  })
}
