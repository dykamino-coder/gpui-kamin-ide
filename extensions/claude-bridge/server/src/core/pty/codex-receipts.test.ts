import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CodexReceipts } from './codex-receipts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const row = (id: string) => JSON.stringify({ type: 'response_item', payload: { id } }) + '\n'

it('indexes asynchronously once and reads only appended bytes for every new receipt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-receipts-'))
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

it('retries incomplete rows and resets on truncation, replacement, deletion and restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-receipts-'))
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
