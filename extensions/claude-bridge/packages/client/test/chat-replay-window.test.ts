import { expect, it } from 'vitest'
import { ChatReplayWindow, REPLAY_TAIL_MAX } from '../session/chat-replay-window.js'

it('agrees with a full replay after out-of-order pages, old duplicates and untagged live turns', () => {
  const view = new ChatReplayWindow()
  const raw = Array.from({ length: 12000 }, (_, i) => ({
    type: i % 3 === 0 ? 'api-request' : 'assistant', uuid: String(i), _pos: i * 10,
  }))
  const live = Array.from({ length: 80 }, (_, i) => ({ type: 'user', uuid: 'live-' + i }))
  view.append(raw.slice(7000))
  view.append(live)
  view.append(raw.slice(0, 3000))
  view.append(raw.slice(3000, 8000))
  view.append(raw.slice(50, 100))
  view.append(live)
  const expected = [...raw.filter(row => row.type === 'assistant'), ...live].slice(-REPLAY_TAIL_MAX)
  const snapshot = view.tail(REPLAY_TAIL_MAX)
  expect(snapshot).toEqual(expected)
  expect(snapshot.at(-1)).toBe(live.at(-1))
  snapshot.length = 0
  expect(view.tail(200)).toEqual(expected.slice(-200))
  view.reset()
  view.append([raw[1]!])
  expect(view.tail(REPLAY_TAIL_MAX)).toEqual([raw[1]])
})

it('keeps the file record when a whole live window gains positions', () => {
  const view = new ChatReplayWindow()
  const rows = Array.from({ length: REPLAY_TAIL_MAX }, (_, i) => ({ type: 'user', uuid: String(i) }))
  view.append(rows)
  const page = rows.map((row, _pos) => ({ ...row, _pos }))
  view.append([...page, { type: 'assistant', uuid: 'answer', _pos: page.length }])
  const snapshot = view.tail(REPLAY_TAIL_MAX)
  expect(snapshot).toHaveLength(REPLAY_TAIL_MAX)
  expect(snapshot[0]).toBe(page[1])
  expect(snapshot.at(-1)).toMatchObject({ uuid: 'answer' })
})

it('ignores telemetry even when there are no chat rows', () => {
  const view = new ChatReplayWindow()
  let reads = 0
  view.append([{ get type() { reads++; return 'tools-used' } }])
  const initial = reads
  for (let i = 0; i < 50; i++) expect(view.tail(200)).toEqual([])
  expect(reads).toBe(initial)
})
