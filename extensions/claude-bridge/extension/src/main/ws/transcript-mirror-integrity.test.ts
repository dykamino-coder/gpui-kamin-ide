// The mirror is the offline history and the resume point: it may hold less than
// the server, never a hole it claims to cover, never a write after its close,
// and its failures are visible instead of silently freezing history.
import { mkdir, mkdtemp, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, expect, it } from 'vitest'
import '@kamin/bridge-client/node'
import { TranscriptMirror } from '@kamin/bridge-client/host/transcript-mirror'

const dirs: string[] = []
const mirrors: TranscriptMirror[] = []
function mirror(...args: ConstructorParameters<typeof TranscriptMirror>): TranscriptMirror {
  const value = new TranscriptMirror(...args)
  mirrors.push(value)
  return value
}
afterAll(async () => {
  await Promise.all(mirrors.map(m => m.close()))
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})
async function dir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'mir-int-'))
  dirs.push(d)
  return d
}
/** Records laid out back to back in the server file, `size` bytes each. */
function rows(from: number, n: number, size = 100, at = from * size): { _pos: number; _posEnd: number; uuid: string }[] {
  return Array.from({ length: n }, (_, i) => ({ _pos: at + i * size, _posEnd: at + (i + 1) * size, uuid: `u${from + i}` }))
}
const uuids = async (m: TranscriptMirror) => ((await m.readTail(1000)) as { uuid: string }[]).map(r => r.uuid)

it('a batch with a hole inside keeps only the part before the hole, and the hole fills later', async () => {
  const m = mirror(await dir(), 'conv')
  const head = rows(0, 2)
  const far = rows(50, 1, 100, 10_000_000)
  await m.append([...head, ...far], 'h')
  expect((await m.readCursor())?.pos).toBe(200)
  expect(await uuids(m)).toEqual(['u0', 'u1'])
  await m.append(rows(2, 2), 'h')
  expect(await uuids(m)).toEqual(['u0', 'u1', 'u2', 'u3'])
  expect((await m.readCursor())?.pos).toBe(400)
})

it('an older page is found behind a record larger than every read window', async () => {
  const m = mirror(await dir(), 'conv')
  const big = 'x'.repeat(6 * 1024 * 1024)
  const records = [{ _pos: 0, uuid: 'small' }, { _pos: 100, uuid: 'huge', text: big }, { _pos: 200, uuid: 'next' }]
  await m.rewriteInOrder(records, 'h')
  const page = (await m.readRange(200, 10)) as { uuid: string }[]
  expect(page.map(r => r.uuid)).toEqual(['small', 'huge'])
})

it('an unreadable mirror is an error, not the start of the history', async () => {
  const d = await dir()
  await mkdir(join(d, 'conv.jsonl'))
  const m = mirror(d, 'conv')
  await expect(m.readRange(500, 10)).rejects.toThrow()
})

it('nothing is written after close, even by an append queued behind it', async () => {
  const d = await dir()
  const m = mirror(d, 'conv')
  await m.append(rows(0, 2), 'h')
  const closing = m.close()
  const late = m.append(rows(2, 2), 'h')
  await Promise.all([closing, late])
  const text = await readFile(join(d, 'conv.jsonl'), 'utf8')
  expect(text.trim().split('\n')).toHaveLength(2)
})

it('a writer that falls behind stops at a confirmed resume point instead of queueing without limit', async () => {
  // One batch of four rows is ~160 serialized bytes: the second does not fit.
  const m = mirror(await dir(), 'conv', { maxPendingBytes: 200 })
  const first = m.append(rows(0, 4), 'h')
  const second = m.append(rows(4, 4), 'h')
  await Promise.all([first, second])
  expect(m.status().state).toBe('behind')
  await m.append(rows(8, 1), 'h')
  expect(await uuids(m)).toEqual(['u0', 'u1', 'u2', 'u3'])
  expect((await m.readCursor())?.pos).toBe(400)
})

it('a write failure is kept as the mirror state and the cursor stays at the last confirmed write', async () => {
  const d = await dir()
  await mkdir(join(d, 'conv.jsonl'))
  const m = mirror(d, 'conv')
  await m.append(rows(0, 2), 'h')
  expect(m.status().state).toBe('failed')
  expect(m.status().error).toBeTruthy()
  expect(await m.readCursor()).toBeNull()
})

it('rows after a hole take the place of the copy, so its end is the end of the chat', async () => {
  const m = mirror(await dir(), 'conv')
  await m.append(rows(0, 2), 'h')
  const far = rows(50, 3, 100, 10_000_000)
  await m.rewriteInOrder(far, 'h')
  expect(await uuids(m)).toEqual(['u50', 'u51', 'u52'])
  const live = rows(53, 1, 100, 10_000_300)
  await m.append(live, 'h')
  expect(await uuids(m)).toEqual(['u50', 'u51', 'u52', 'u53'])
  expect((await m.readCursor())?.pos).toBe(10_000_400)
})

it('a live row behind a hole brings what the host holds, and an older snapshot changes nothing', async () => {
  const m = mirror(await dir(), 'conv')
  await m.append(rows(0, 2), 'h')
  const held = [...rows(0, 2), ...rows(50, 3, 100, 10_000_000)]
  await m.append(held.slice(-1), 'h', () => held)
  expect(await uuids(m)).toEqual(['u50', 'u51', 'u52'])
  await m.rewriteInOrder(rows(0, 2), 'h')
  expect(await uuids(m)).toEqual(['u50', 'u51', 'u52'])
})

it('opens offline on the newest complete run after several gaps, with a matching resume proof', async () => {
  const d = await dir()
  const first = mirror(d, 'offline')
  await first.append(rows(0, 2), 'h')
  const question = 3_000_000
  const tail = rows(80, 2, 100, question)
  const held = [...tail, ...rows(0, 2), ...rows(20, 4, 100, 1_000_000)]
  await first.append(tail, 'h', () => held)
  await first.close()
  const reopened = mirror(d, 'offline')
  expect(await uuids(reopened)).toEqual(['u80', 'u81'])
  expect(await reopened.readCursor()).toMatchObject({ pos: question + 200, lastPos: question + 100, lastUuid: 'u81' })
})
