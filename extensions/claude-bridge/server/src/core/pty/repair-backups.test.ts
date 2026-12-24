import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { repairJsonlTail } from './jsonl-repair'

vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))

let dir: string
let file: string
const row = `${JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'hi' } })}\n`
const names = () => fs.readdirSync(dir).sort()
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kamin-tails-'))
  file = path.join(dir, 'chat.jsonl')
  fs.writeFileSync(file, row)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('keeps the last two backups of a transcript, and touches nothing else', async () => {
  const others = ['chat.jsonl.bak-1-tail-1.txt', 'chat.jsonl.navigation-state', 'other.jsonl.bak-1-tail-1']
  for (const name of others) fs.writeFileSync(path.join(dir, name), 'kept')
  // 9 before 10: the order is that of the times, not of the names.
  for (const at of [9, 10]) fs.writeFileSync(path.join(dir, `chat.jsonl.bak-${at}-tail-0`), 'old')
  for (const at of [11, 12]) {
    fs.appendFileSync(file, `{"torn ${at}`)
    vi.spyOn(Date, 'now').mockReturnValue(at)
    expect(await repairJsonlTail(file)).toMatchObject({ repaired: true })
    const start = Buffer.byteLength(row)
    expect(names().filter((name) => /^chat\.jsonl\.bak-\d+-tail-\d+$/.test(name))).toEqual(
      [
        at === 11 ? 'chat.jsonl.bak-10-tail-0' : `chat.jsonl.bak-11-tail-${start}`,
        `chat.jsonl.bak-${at}-tail-${start}`,
      ].sort(),
    )
  }
  expect(fs.readFileSync(path.join(dir, `chat.jsonl.bak-12-tail-${Buffer.byteLength(row)}`), 'utf8')).toBe('{"torn 12')
  expect(names()).toEqual(expect.arrayContaining(others))
  expect(fs.readFileSync(file, 'utf8')).toBe(row)
})

it('removes no backup when there was nothing to repair', async () => {
  for (const at of [1, 2, 3]) fs.writeFileSync(path.join(dir, `chat.jsonl.bak-${at}-tail-0`), 'old')
  expect(await repairJsonlTail(file)).toMatchObject({ repaired: false })
  expect(names()).toHaveLength(4)
})
