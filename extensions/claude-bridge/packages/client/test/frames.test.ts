// F20: a frame that cannot be read, or whose handling throws, is reported by
// its channel and size (never its content); the session is restored at most
// once per window.
import { expect, it } from 'vitest'
import { LOST_FRAME_RESYNC_MS, LostFrames, readFrame } from '../index.js'

it('tells a frame it could not read from one whose handling failed', () => {
  const seen: unknown[] = []
  expect(readFrame(Buffer.from('{"type":"jsonl:status","status":"watching"}'), (msg) => seen.push(msg))).toEqual({ kind: 'ok' })
  expect(seen).toEqual([{ type: 'jsonl:status', status: 'watching' }])
  const secret = '{"type":"session:output","data":"token-abc"'
  const malformed = readFrame(Buffer.from(secret), () => {})
  expect(malformed).toMatchObject({ kind: 'malformed', bytes: secret.length })
  expect(JSON.stringify(malformed)).not.toContain('token-abc')
  expect(readFrame(Buffer.from('[1]'), () => {})).toMatchObject({ kind: 'malformed' })
  const failed = readFrame(Buffer.from('{"type":"jsonl:entries","entries":["token-abc"]}'), () => { throw new Error('boom') })
  expect(failed).toEqual({ kind: 'failed', type: 'jsonl:entries', bytes: 48, error: 'boom' })
})

it('restores the session at most once per window; further losses are reported only', () => {
  const lost = new LostFrames()
  expect(lost.shouldResync(1000)).toBe(true)
  expect(lost.shouldResync(1000 + LOST_FRAME_RESYNC_MS - 1)).toBe(false)
  expect(lost.shouldResync(1000 + LOST_FRAME_RESYNC_MS)).toBe(true)
})
