import { note, placeholder, upload, wire, writeAnswer } from './interrupted-wire.test-support'
import fs from 'node:fs'
import { dirname } from 'node:path'
import { expect, it } from 'vitest'
import { line, prior, prompt, prose, read, reply, sessionAt, start, visible } from './interrupted-preview.test-support'
import { repairJsonlTail } from './jsonl-repair'
import { interruptedTurn } from './restart-notice'

function question(id: string, parent: string, content: string) {
  return {
    ...prompt(id, parent, content),
    origin: { kind: 'human' },
    promptSource: 'typed',
    timestamp: new Date(Date.now() - 141).toISOString(),
  }
}

async function dispatch(file: string, content: string | object[], n: number) {
  const s = sessionAt(dirname(file), file)
  s.engine = 'claude'
  s.streamProtocol = 1
  s.id = 'chat-' + n
  const frames: string[] = []
  s.ws!.send = (raw: string) => {
    frames.push(raw)
  }
  const messages = [
    { role: 'user', content },
    { role: 'system', content: [note] },
  ]
  await upload(s, JSON.stringify({ stream: true, messages }), 'haiku')
  const reader = wire.readers.shift()!
  return () => {
    writeAnswer(reader, n)
    expect(frames.some((raw) => raw.includes('part '))).toBe(true)
    const stop = interruptedTurn(s, 'chat_closed', true)!
    reader.abort('cancel', true)
    return () => {
      const original = fs.readFileSync(file)
      stop()
      expect(original.equals(fs.readFileSync(file))).toBe(true)
    }
  }
}

const flushed = ['before dispatch', 'before cut', 'before cut with service', 'during stop']
it.each(['late', 'late with service', 'absent', 'different', 'opaque', ...flushed])(
  'never reuses the previous interrupted question when the next row is %s',
  async (mode) => {
    const { file } = start()
    fs.writeFileSync(file, prior())
    const issue = async (n: number, body: string) => {
      const service = n === 2 && mode.endsWith('with service')
      const row = question('q' + n, n === 1 ? 'a' : service ? 'service-t1' : 't1', body)
      const write = () =>
        fs.appendFileSync(
          file,
          line(row) +
            line({
              type: 'attachment',
              attachment: { type: 'total_tokens_reminder' },
              parentUuid: row.uuid,
              uuid: 't' + n,
            }),
        )
      const content =
        mode === 'opaque' && n === 2
          ? [
              { type: 'text', text: 'extra' },
              { type: 'text', text: body },
            ]
          : body
      if (n === 2 && mode === 'before dispatch') write()
      const cut = await dispatch(file, content, n)
      if (service) fs.appendFileSync(file, line(placeholder('t1')))
      if (n === 1 || mode.startsWith('before cut')) write()
      const stop = cut()
      if (n === 2 && mode === 'during stop') write()
      stop()
      if (n === 2 && (mode.startsWith('late') || mode === 'different')) write()
    }
    const shown = () =>
      visible(file).flatMap((r) => {
        if (r.type === 'user') return [r.uuid]
        return r.message?.id?.match(/^msg_[12]$/) ? [r.message.id + '@' + r.parentUuid] : []
      })
    await issue(1, 'Continue')
    expect(shown()).toEqual(['p', 'q1', 'msg_1@q1'])
    await issue(2, mode === 'different' ? 'Explain' : 'Continue')
    const expected = ['p', 'q1', 'msg_1@q1']
    if (mode !== 'absent' && mode !== 'opaque') expected.push('q2')
    if (flushed.includes(mode)) expected.push('msg_2@q2')
    expect(shown()).toEqual(expected)
    await repairJsonlTail(file)
    expect(shown()).toEqual(expected)
    expect(shown()).toEqual(expected)
    expect(read(file + '.bridge-notices.jsonl').filter((r) => r.parentUuid === 'q1')).toHaveLength(1)
  },
)

it.each([0, 66])('keeps both sides of the real repair boundary with %i padding rows', async (padding) => {
  const { file } = start()
  const gap = line({ type: 'api-request-blob', message: { role: 'system', content: 'x'.repeat(65536) } }).repeat(
    padding,
  )
  fs.writeFileSync(
    file,
    prior() +
      line(placeholder('a')) +
      line(question('new', 'service-a', 'first')) +
      gap +
      line(reply('past', 'new', 'past', 'end_turn', 'msg_past')),
  )
  if (padding) expect((await repairJsonlTail(file)).repaired).toBe(false)
  fs.appendFileSync(file, line(question('cut', 'past', 'question')) + line(placeholder('cut')))
  const next = question('latest', 'service-cut', 'later')
  const cut = await dispatch(file, 'later', 5)
  fs.appendFileSync(file, line(next))
  cut()()
  const before = prose(visible(file))
  expect(before).toContain('part 5')
  const changed = await repairJsonlTail(file)
  expect(changed.droppedSynthetic).toBe(padding ? 1 : 2)
  expect(changed.relinkedParents).toBe(changed.droppedSynthetic)
  expect(prose(visible(file))).toEqual(before)
  fs.appendFileSync(file, line(placeholder('latest')) + line(question('next', 'service-latest', 'follow up')))
  expect(prose(visible(file))).toEqual(before)
  expect(prose(visible(file))).toEqual(before)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('later', 'other'))
  expect(prose(visible(file))).not.toContain('part 5')
})
