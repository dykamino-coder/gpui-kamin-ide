import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { BRIDGE_RECEIPT_PREFIX, CodexReceipts } from './codex-receipts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const row = (id: string) => JSON.stringify({ type: 'response_item', payload: { id } }) + '\n'

it('indexes only Bridge ids including escaped and split prefixes without accepting text matches', async () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'codex-filtered-'))
  dirs.push(dir)
  const file = path.join(dir, 'rollout.jsonl')
  const index = new CodexReceipts(BRIDGE_RECEIPT_PREFIX)
  const header = '{"type":"response_item","payload":{"padding":"'
  const tail = '","id":"'
  const padding = 'x'.repeat(256 * 1024 - 3 - header.length - tail.length)
  const split = header + padding + tail + 'bridge-one"}}\n'
  const falseMatch = JSON.stringify({ type: 'response_item', payload: { id: 'native', text: 'bridge-one' } })
  const escaped = row('bridge-two').replace('bridge-', '\\u0062ridge-')
  fs.writeFileSync(file, split + row('native-only') + falseMatch + '\n' + escaped + row('bridge-three').trimEnd())
  expect([...(await index.read(file))]).toEqual(['bridge-one', 'bridge-two'])
  fs.appendFileSync(file, '\n')
  expect([...(await index.read(file))]).toEqual(['bridge-one', 'bridge-two', 'bridge-three'])
})

it('indexes asynchronously once and reads only appended bytes for every new receipt', async () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'codex-receipts-'))
  dirs.push(dir)
  const file = path.join(dir, 'rollout.jsonl')
  fs.writeFileSync(file, Array.from({ length: 40000 }, (_, i) => row(`old-${i}`)).join(''))
  const receipts = new CodexReceipts()
  let yielded = false
  const timer = setTimeout(() => {
    yielded = true
  }, 0)
  expect((await receipts.read(file)).has('old-39999')).toBe(true)
  clearTimeout(timer)
  expect(yielded).toBe(true)
  expect(receipts.bytesRead).toBe(fs.statSync(file).size)
  for (let i = 0; i < 8; i++) {
    const delta = row(`new-${i}`)
    const before = receipts.bytesRead
    fs.appendFileSync(file, delta)
    expect((await receipts.read(file)).has(`new-${i}`)).toBe(true)
    expect(receipts.bytesRead - before).toBe(Buffer.byteLength(delta))
    expect((await receipts.read(file)).has('missing')).toBe(false)
    expect(receipts.bytesRead - before).toBe(Buffer.byteLength(delta))
  }
})

it('keeps split UTF-8 and exact offsets across a large receipt and an unfinished tail', async () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'codex-receipts-'))
  dirs.push(dir)
  const file = path.join(dir, 'rollout.jsonl')
  const receipts = new CodexReceipts()
  const prefix = row('before') + '{"type":"response_item","payload":{"padding":"'
  const middle = '","id":"'
  const padding = 'x'.repeat(32 * 65536 - 1 - Buffer.byteLength(prefix + middle))
  const first = prefix + padding + middle + 'ёж🟢"}}\r\n' + row('after')
  const tail = row('last').trimEnd()
  fs.writeFileSync(file, first + tail)
  expect([...(await receipts.read(file))]).toEqual(['before', 'ёж🟢', 'after'])
  const before = receipts.bytesRead
  fs.appendFileSync(file, '\n')
  expect([...(await receipts.read(file))]).toEqual(['before', 'ёж🟢', 'after', 'last'])
  expect(receipts.bytesRead - before).toBe(Buffer.byteLength(tail) + 1)
})

it('retries incomplete rows and resets on truncation, replacement, deletion and restart', async () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'codex-receipts-'))
  dirs.push(dir)
  const file = path.join(dir, 'rollout.jsonl')
  const receipts = new CodexReceipts()
  fs.writeFileSync(file, row('first') + row('partial').trimEnd())
  expect([...(await receipts.read(file))]).toEqual(['first'])
  fs.appendFileSync(file, '\n')
  expect([...(await receipts.read(file))]).toEqual(['first', 'partial'])
  fs.writeFileSync(file, row('short'))
  expect([...(await receipts.read(file))]).toEqual(['short'])
  fs.renameSync(file, `${file}.old`)
  fs.writeFileSync(file, row('replacement-longer-than-old'))
  expect([...(await receipts.read(file))]).toEqual(['replacement-longer-than-old'])
  expect([...(await new CodexReceipts().read(file))]).toEqual(['replacement-longer-than-old'])
  fs.unlinkSync(file)
  expect([...(await receipts.read(file))]).toEqual([])
})
