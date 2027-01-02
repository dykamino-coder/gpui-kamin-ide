// What stands in the journal before the question has no say in its answer's words.
import fs from 'node:fs'
import { expect, it } from 'vitest'
import {
  line,
  prior,
  prompt,
  prose,
  read,
  reply,
  start,
  streamEntry,
  visible,
} from './interrupted-preview.test-support'
import { repairJsonlTail } from './jsonl-repair'
import { interruptedTurn, noticesBefore } from './restart-notice'

const frame = { ...reply('stub', null, 'reply to ONE'), __streaming: true }
const padding = line({ type: 'progress', content: 'x'.repeat(1024 * 1024) })
const before: Record<string, () => string> = {
  'more than 16 MB': () => prior() + padding.repeat(17),
  'the same words, answered': () =>
    line(prompt('p', null, 'ONE')) + line(reply('a', 'p', 'whole', 'end_turn', 'msg_old')),
  'an unreadable row': () => '{bad}\n' + prior(),
}

it.each(Object.keys(before))('keeps the cut words after %s', async (name) => {
  const { s, file } = start()
  fs.writeFileSync(file, before[name]!() + line(prompt('q', 'a', 'ONE')))
  streamEntry(s, frame, 'ONE')
  interruptedTurn(s, 'app_closed', true)!()
  await repairJsonlTail(file)
  expect(prose(visible(file))).toBe('wholereply to ONE')
  const page = await noticesBefore(file, fs.statSync(file).size)
  expect(page).toMatchObject([{ parentUuid: 'q', interruptedPreview: { text: 'reply to ONE' } }])
  // The chat goes on, past another 16 MB.
  fs.appendFileSync(file, line(prompt('next', 'q', 'TWO')) + padding.repeat(17))
  expect(prose(visible(file))).toBe('wholereply to ONE')
  fs.appendFileSync(
    file,
    line(prompt('last', 'next', 'ONE')) + line(reply('b', 'last', ' done', 'end_turn', 'msg_new')),
  )
  expect(prose(visible(file))).toBe('wholereply to ONE done')
})

it('shows the words an earlier version saved with a digest of the whole journal', () => {
  const { s, file } = start()
  streamEntry(s, frame, 'ONE')
  interruptedTurn(s, 'app_closed', true)!()
  const sidecar = file + '.bridge-notices.jsonl'
  const [saved] = read(sidecar) as Array<object>
  const { size } = fs.statSync(file)
  fs.writeFileSync(sidecar, line({ ...saved, proof: { key: '1/2/3', size, digest: 'f'.repeat(64) } }))
  expect(prose(visible(file))).toBe('wholereply to ONE')
  fs.appendFileSync(file, line(reply('b', 'q', 'official', 'end_turn', 'msg_new')))
  expect(prose(visible(file))).toBe('wholeofficial')
})
