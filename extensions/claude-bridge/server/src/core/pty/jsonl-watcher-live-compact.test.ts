import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { describe, it, expect, afterEach } from 'vitest'
import { writeFileSync, appendFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlWatcher } from './jsonl-watcher'
import type { JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'

/** A live `/compact` appends a compact_boundary to the SAME transcript file, so
 *  it rides the tail reader — not switchToFile (a new file, which re-runs the
 *  full replay). The segment strip is driven by the server's authoritative
 *  segmentIndex, which used to be built ONCE at replayComplete: without a live
 *  rebuild the strip kept showing the pre-compact "Current" segment (stale count,
 *  no new segment) until a reload. */
describe('JsonlWatcher — live /compact rebuilds the segment index', () => {
  const dirs: string[] = []
  const watchers: JsonlWatcher[] = []
  afterEach(() => {
    for (const w of watchers.splice(0)) w.stop()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  const rec = (o: unknown): string => `${JSON.stringify(o)}\n`
  const user = (uuid: string, ts: string, text: string) =>
    rec({ type: 'user', uuid, timestamp: ts, message: { role: 'user', content: text } })
  const assistant = (uuid: string, ts: string, text: string) =>
    rec({ type: 'assistant', uuid, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const boundary = (uuid: string, ts: string) =>
    rec({ type: 'system', subtype: 'compact_boundary', uuid, timestamp: ts })

  const lastIndex = (statuses: JsonlStatus[]): JsonlStatus['segmentIndex'] =>
    statuses.filter((s) => s.segmentIndex).pop()?.segmentIndex

  it('keeps exact ranges and counts through five compactions and replay', async () => {
    const statuses: JsonlStatus[] = []
    const dir = testDirectorySync(join(tmpdir(), 'jsonl-live-compact-'))
    dirs.push(dir)
    const file = join(dir, 'conv.jsonl')
    // One prior compaction already in the file → initial index has 1 boundary.
    writeFileSync(
      file,
      user('u1', '2026-07-24T00:00:00.000Z', 'hello') +
        boundary('b1', '2026-07-24T00:01:00.000Z') +
        assistant('a1', '2026-07-24T00:02:00.000Z', 'hi'),
    )

    const w = new JsonlWatcher(
      Date.now(),
      () => true,
      (s) => {
        statuses.push(s)
      },
    )
    watchers.push(w)
    ;(w as unknown as { filePath: string }).filePath = file

    w.replayAll()
    // Initial replay: index carries exactly the one existing boundary.
    await expect.poll(() => lastIndex(statuses)?.boundaries.length, { timeout: 5000 }).toBe(1)

    // Four more compactions in the same file. Non-ASCII text makes byte
    // offsets diverge from JS string lengths after the first live append.
    const times = ['2026-07-24T00:01:00.000Z']
    const offsets = [0, Buffer.byteLength(user('u1', '2026-07-24T00:00:00.000Z', 'hello'))]
    const tail = w as unknown as { checkForNewContent(): Promise<void> }
    for (let i = 2; i <= 5; i++) {
      const ts = `2026-07-24T0${i}:00:00.000Z`
      times.push(ts)
      offsets.push(statSync(file).size)
      statuses.length = 0
      appendFileSync(file, boundary('b' + i, ts) + assistant('a' + i, `2026-07-24T0${i}:01:00.000Z`, 'после сжатия 📝'))
      await tail.checkForNewContent()
      await expect.poll(() => lastIndex(statuses)?.boundaries.length, { timeout: 2000 }).toBe(i)
      expect(lastIndex(statuses)?.counts).toEqual(Array(i + 1).fill(1))
    }
    const index = lastIndex(statuses)
    statuses.length = 0
    w.replayAll()
    await expect.poll(() => lastIndex(statuses), { timeout: 2000 }).toEqual(index)
    offsets.push(statSync(file).size)
    for (let i = 0; i <= times.length; i++) {
      expect(await w.segmentRange(times[i - 1] ?? '', times[i] ?? '')).toEqual({
        lower: offsets[i],
        upper: offsets[i + 1],
      })
    }
  })

  it('does not rebuild the index for an ordinary (non-boundary) tail append', async () => {
    const statuses: JsonlStatus[] = []
    const dir = testDirectorySync(join(tmpdir(), 'jsonl-live-nocompact-'))
    dirs.push(dir)
    const file = join(dir, 'conv.jsonl')
    writeFileSync(file, user('u1', '2026-07-24T00:00:00.000Z', 'hello'))

    const w = new JsonlWatcher(
      Date.now(),
      () => true,
      (s) => {
        statuses.push(s)
      },
    )
    watchers.push(w)
    ;(w as unknown as { filePath: string }).filePath = file

    w.replayAll()
    await expect.poll(() => statuses.some((s) => s.replayComplete), { timeout: 5000 }).toBe(true)

    // A plain assistant turn — no boundary, so no segmentIndex resend.
    appendFileSync(file, assistant('a1', '2026-07-24T00:01:00.000Z', 'hi'))
    statuses.length = 0
    await (w as unknown as { checkForNewContent(): Promise<void> }).checkForNewContent()
    await new Promise((r) => setTimeout(r, 100))

    expect(statuses.some((s) => s.segmentIndex)).toBe(false)
  })
})
