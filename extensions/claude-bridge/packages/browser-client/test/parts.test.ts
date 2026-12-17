import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_PARTS, PART_CHARS, partsOf, postsFor } from '@kamin/bridge-contracts/message-parts'
import { joinParts } from '../src/parts'
import { MAX_BUFFER } from '../src/socket-limits'

test('the encoder and both receivers agree on Unicode, split surrogate pairs and the last accepted part', () => {
  const text = '🚀'.repeat((MAX_PARTS - 2) / 2)
  const posts = postsFor(text, 1)
  assert.equal(posts.length, MAX_PARTS)
  for (const source of ['socket', 'port'] as const) {
    const seen: unknown[] = []
    const receive = joinParts(value => seen.push(value), () => assert.fail('unexpected rejection'), source)
    for (const post of posts) receive(JSON.parse(JSON.stringify(post)))
    assert.deepEqual(seen, [text])
  }
  assert.deepEqual(postsFor(text + 'x', 1), [])
  assert.throws(() => partsOf('abc', 0), RangeError)
  assert.throws(() => partsOf('abc', PART_CHARS + 1), RangeError)
})

test('a socket cannot retain a multipart reply larger than its host buffer', () => {
  const data = 'a'.repeat(PART_CHARS)
  let invalid = 0
  const receive = joinParts(() => assert.fail('incomplete reply'), () => invalid++, 'socket')
  const count = MAX_BUFFER / PART_CHARS + 2
  for (let index = 0; index < count - 1; index++) receive({ kind: 'part', key: 'a', count, index, data })
  assert.equal(invalid, 1)
})

test('generic ports can interleave messages while the ordered socket refuses a missing final part', () => {
  const parts = postsFor('xy', 2)
  const event = { kind: 'event', channel: 'unrelated' }
  for (const source of ['port', 'socket'] as const) {
    const seen: unknown[] = []
    const receive = joinParts(value => seen.push(value), () => seen.push('invalid'), source)
    receive(parts[0])
    receive(event)
    receive(parts[1])
    assert.deepEqual(seen, source === 'port' ? [event, 'xy'] : ['invalid'])
  }
})
