import { upload, wire } from './interrupted-wire.test-support'
import fs from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { expect, it } from 'vitest'
import {
  streamEntry,
  line,
  prior,
  prompt,
  prose,
  read,
  reply,
  sessionAt,
  start,
  visible,
} from './interrupted-preview.test-support'
import { repairJsonlTail } from './jsonl-repair'
import { interruptedTurn } from './restart-notice'
import { publishSubmission } from './submission-receipts'

function placeholder(parent: string) {
  const row = reply('service-' + parent, parent, 'No response requested.', 'end_turn', 'service_' + parent)
  row.message.model = '<synthetic>'
  return row
}

const text = (text: string) => ({ type: 'text', text })
const note = text('<system-reminder>context</system-reminder>')

function writeAnswer(reader: (typeof wire.readers)[number], n: number) {
  const send = (type: string, event: object) =>
    reader.write(Buffer.from('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...event }) + '\n\n'))
  send('message_start', {
    message: {
      id: 'msg_' + n,
      role: 'assistant',
      model: 'haiku',
      content: [],
      usage: { input_tokens: 2, cache_read_input_tokens: 60000 },
    },
  })
  send('content_block_start', { index: 0, content_block: text('') })
  for (const word of ['part ', String(n)])
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } })
}

// The request precedes the journal flush. In a resumed chat even api-request
// can precede the user row in the very same write.
for (const permissionMode of ['plan', 'bypassPermissions']) {
  it.each(['pair', 'pair after pause', 'app closed'])('%s in ' + permissionMode, async (mode) => {
    const { file } = start()
    fs.writeFileSync(file, prior())
    let parent = 'a'
    const seen: string[] = []
    const cuts = mode === 'app closed' ? 1 : 2
    for (let n = 1; n <= cuts; n++) {
      const s = sessionAt(dirname(file), file)
      s.engine = 'claude'
      s.streamProtocol = 1
      const sentFrames: string[] = []
      s.ws!.send = (raw: string) => {
        sentFrames.push(raw)
      }
      const uuid = 'question-' + n
      const content = 'Write sentence ' + n
      const sent = Date.now()
      const user = {
        ...prompt(uuid, parent, content),
        origin: { kind: 'human' },
        promptSource: 'typed',
        permissionMode,
        promptId: 'prompt-' + n,
        timestamp: new Date(sent - 150).toISOString(),
      }
      const message = { role: 'user', content: n === 2 ? content : [note, text(content), note] }
      await upload(
        s,
        JSON.stringify({ stream: true, messages: [message, { role: 'system', content: [note] }] }),
        'haiku',
      )
      const reader = wire.readers.shift()!
      await wait(n === 1 ? 73 : 69)
      const request =
        line({ type: 'api-request-blob', message }) +
        line({ type: 'api-request', timestamp: new Date(sent).toISOString() })
      let batch = n === 1 ? line(user) + request : request + line(user)
      parent = uuid
      for (const type of permissionMode === 'plan'
        ? ['plan_mode', 'total_tokens_reminder']
        : ['total_tokens_reminder']) {
        const id = type + n
        batch += line({ type: 'attachment', uuid: id, parentUuid: parent, attachment: { type } })
        parent = id
      }
      fs.appendFileSync(file, batch + line({ type: 'api-request-route' }) + line({ type: 'mode' }))
      publishSubmission(s, { id: 'sent-' + n, uuid, state: 'read', text: content, createdAt: sent })
      writeAnswer(reader, n)
      expect(sentFrames.some((raw) => raw.includes('part '))).toBe(true)
      const stop = interruptedTurn(s, cuts === 1 ? 'app_closed' : 'chat_closed', true)!
      reader.abort('cancel', true)
      fs.appendFileSync(file, line({ type: 'cost-state' }) + line({ type: 'last-prompt' }))
      const journal = fs.readFileSync(file)
      stop()
      expect(fs.readFileSync(file).equals(journal)).toBe(true)
      seen.push(prose(visible(file)))
      if (mode === 'pair after pause' && n === 1) await wait(1500)
      const service = placeholder(parent)
      fs.appendFileSync(file, line(service))
      parent = service.uuid
      seen.push(prose(visible(file)))
    }
    if (cuts === 2)
      fs.appendFileSync(
        file,
        line(prompt('short', parent, 'Finish')) + line(reply('answer', 'short', 'done', 'end_turn', 'msg_last')),
      )
    const marks = read(file + '.bridge-notices.jsonl')
    expect(marks).toHaveLength(cuts)
    const answers = Array.from({ length: cuts }, (_, i) => 'part ' + (i + 1))
    const after = Array.from({ length: 3 }, () => prose(visible(file)))
    expect({ previews: marks.filter((m) => 'interruptedPreview' in m).length, seen, after }).toEqual({
      previews: cuts,
      seen: answers.flatMap((_, i) => Array(2).fill('whole' + answers.slice(0, i + 1).join(''))),
      after: Array(3).fill('whole' + answers.join('') + (cuts === 2 ? 'done' : '')),
    })
    expect(marks.map((m) => m.parentUuid)).toEqual(answers.map((_, i) => 'question-' + (i + 1)))
    // Simulate the existing resume pass on this temporary fixture. It
    // republishes the file and relinks children of removed placeholders.
    expect((await repairJsonlTail(file)).droppedSynthetic).toBe(cuts)
    expect([prose(visible(file)), prose(visible(file))]).toEqual(after.slice(1))
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Write sentence 1', 'Write sentence X'))
    expect(prose(visible(file))).toBe(cuts === 2 ? 'wholedone' : 'whole')
  })
}

it.each(['future', 'undated', 'intervening', 'repeated', 'other', 'reused uuid'])(
  'declines an unproven late question (%s)',
  async (mode) => {
    const { file, s } = start()
    s.streamProtocol = 1
    const content = mode === 'repeated' ? 'prior' : 'wanted'
    const frames: string[] = []
    s.ws!.send = (raw: string) => {
      frames.push(raw)
    }
    await upload(s, JSON.stringify({ messages: [{ role: 'user', content }] }), 'haiku')
    const reader = wire.readers.shift()!
    const timestamp =
      mode === 'undated' ? undefined : new Date(Date.now() + (mode === 'future' ? 60_000 : -60_000)).toISOString()
    if (mode === 'intervening') fs.appendFileSync(file, line(prompt('extra', 'q', 'between')))
    const row = prompt(mode === 'reused uuid' ? 'q' : 'new', 'q', mode === 'other' ? 'other' : content)
    fs.appendFileSync(file, line({ ...row, timestamp }))
    writeAnswer(reader, 3)
    expect(frames.some((raw) => raw.includes('part '))).toBe(true)
    interruptedTurn(s, 'chat_closed', true)!()
    reader.abort('cancel', true)
    expect(read(file + '.bridge-notices.jsonl')[0]).not.toHaveProperty('interruptedPreview')
  },
)

it.each(['before', 'after', 'literal', 'other'])('recognizes only the CLI placeholder (%s)', (mode) => {
  const { s, file } = start()
  streamEntry(s, { ...reply('stub', null, 'partial'), __streaming: true }, 'ONE')
  const service = placeholder('q')
  if (mode === 'literal') service.message.model = 'haiku'
  if (mode === 'other') service.message.content = [text('An actual answer')]
  const publish = () => fs.appendFileSync(file, line(service))
  if (mode === 'before') publish()
  interruptedTurn(s, 'app_closed', true)!()
  if (mode !== 'before') publish()
  const show = () => visible(file).find((r) => r.subtype === 'turn_interrupted')?.interruptedPreview?.text
  expect(show()).toBe(mode === 'before' || mode === 'after' ? 'partial' : undefined)
  fs.appendFileSync(file, line(reply('actual', service.uuid, 'final', 'end_turn')))
  expect(show()).toBeUndefined()
  expect(prose(visible(file))).not.toContain('partial')
})
