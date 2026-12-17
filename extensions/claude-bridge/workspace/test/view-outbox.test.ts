import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { entryFrames, FRAME_BUDGET, MAX_WAITING, SEND_WINDOW, ViewOutbox } from '../src/view-outbox.js'

const event = (channel: string, ...args: unknown[]): HostFrame => ({ kind: 'event', channel, args })
const tick = () => new Promise(resolve => setImmediate(resolve))

function slowView() {
  const sent: HostFrame[] = []
  const pending: Array<(ok: boolean) => void> = []
  const outbox = new ViewOutbox(frame => { sent.push(frame); return new Promise(resolve => pending.push(resolve)) })
  const release = async (count = pending.length) => { for (const resolve of pending.splice(0, count)) resolve(true); await tick() }
  return { sent, pending, outbox, release }
}

test('a snapshot is produced only as fast as the view takes it, and live frames wait behind it in order', async () => {
  const { sent, outbox, release } = slowView()
  let produced = 0
  function* snapshot() { for (let i = 0; i < 100; i++) { produced++; yield event('jsonl-entries', 'tab', [i]) } }
  outbox.stream(snapshot())
  const live = outbox.post(event('session:activity', 'tab'))
  assert.equal(sent.length, SEND_WINDOW, 'only a window of frames reaches a view that is not reading')
  assert.equal(produced, SEND_WINDOW, 'the rest of the snapshot is not built yet')
  while (sent.length < 101) await release()
  await release()
  assert.equal(await live, true)
  assert.deepEqual(sent.map(frame => frame.channel === 'jsonl-entries' ? (frame.args as any)[1][0] : frame.channel),
    [...Array.from({ length: 100 }, (_, i) => i), 'session:activity'])
})

test('a view that never reads gets everything handed to its bounded transport after the waiting limit', async () => {
  const { sent, outbox } = slowView()
  outbox.stream(Array.from({ length: 100 }, (_, i) => event('jsonl-entries', 'tab', [i])))
  // A window of the snapshot goes out; MAX_WAITING live frames may wait, one more hands everything over.
  for (let i = 0; i < MAX_WAITING; i++) void outbox.post(event('session:activity', String(i)))
  assert.equal(sent.length, SEND_WINDOW)
  void outbox.post(event('session:activity', 'over'))
  assert.equal(sent.length, 100 + MAX_WAITING + 1, 'the transport decides (and closes a slow client); nothing piles up here')
})

test('a live frame is not held by another live frame the page has not answered yet', async () => {
  const { sent, outbox } = slowView()
  for (let i = 0; i < SEND_WINDOW * 2; i++) void outbox.post(event('invoke-reply-held-for-a-human'))
  assert.equal(sent.length, SEND_WINDOW * 2)
})

test('a closed view answers false and drops what waits', async () => {
  const { outbox, release } = slowView()
  outbox.stream(Array.from({ length: SEND_WINDOW + 1 }, () => event('x')))
  const waiting = outbox.post(event('late'))
  outbox.close()
  assert.equal(await waiting, false)
  assert.equal(await outbox.post(event('after')), false)
  await release()
})

test('one typical chat snapshot reaches the renderer without an intermediate partial history', () => {
  const entries = Array.from({ length: 200 }, (_, i) => ({ uuid: String(i), text: 'История '.repeat(80) }))
  const frames = [...entryFrames(entries, slice => event('jsonl-entries', 'tab', slice))]
  assert.deepEqual(frames, [event('jsonl-entries', 'tab', entries)])
})

test('snapshot payload budget counts wire bytes for multilingual chat history', () => {
  const entries = Array.from({ length: 4 }, (_, i) => ({ i, text: '界'.repeat(400_000) }))
  const frames = [...entryFrames(entries, slice => event('jsonl-entries', 'tab', slice))]
  assert.equal(frames.length, 2)
  assert.deepEqual(frames.flatMap(frame => (frame.args as any)[1]), entries)
  for (const frame of frames) assert.ok(Buffer.byteLength(JSON.stringify(frame)) <= FRAME_BUDGET)
})

test('snapshot frames are split by size, not only by count', () => {
  const big = 'x'.repeat(FRAME_BUDGET / 3)
  const frames = [...entryFrames(Array.from({ length: 10 }, () => ({ big })), slice => event('jsonl-entries', 'tab', slice))]
  for (const frame of frames) assert.ok(JSON.stringify(frame).length < FRAME_BUDGET + 1024)
  assert.equal(frames.flatMap(frame => (frame.args as any)[1]).length, 10)
  const small = [...entryFrames(Array.from({ length: 250 }, (_, i) => i), slice => event('jsonl-entries', 'tab', slice))]
  assert.deepEqual(small.map(frame => (frame.args as any)[1].length), [200, 50])
})
