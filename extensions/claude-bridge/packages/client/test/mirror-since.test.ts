import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import '@kamin/bridge-client/node'
import { readMirrorSince } from '../host/mirror-tail.js'

let dir: string, file: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-since-')); file = path.join(dir, 'chat.jsonl') })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const HOUR = 3_600_000
const START = Date.parse('2026-01-01T00:00:00Z')
const row = (hour: number, type: string, text: string) => ({ type, uuid: `${type}-${hour}`, timestamp: new Date(START + hour * HOUR).toISOString(), text })
const write = (rows: object[]) => fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
const users = (since: number) => readMirrorSince(file, START + since * HOUR, r => r.type === 'user') as Promise<Array<{ uuid: string; text: string }>>

it('finds a message above lines longer than a block, whole at every cut', async () => {
  // Three-byte letters: a block may end inside one.
  const text = 'я€'.repeat(300_000)
  write([row(0, 'user', 'first'), row(5, 'user', text), row(6, 'assistant', 'x'.repeat(2_500_000)), row(7, 'assistant', 'end')])
  const rows = await users(5)
  expect(rows.map(r => r.uuid)).toEqual(['user-0', 'user-5'])
  expect(rows[1]!.text === text).toBe(true)
})

it('stops at the first block older than asked, and names the oldest row it reached', async () => {
  const filler = 'x'.repeat(600_000)
  write(Array.from({ length: 12 }, (_, i) => row(i * 10, i % 2 ? 'assistant' : 'user', filler)))
  const rows = await users(100)
  expect(rows.at(-1)!.uuid).toBe('user-100')
  expect(rows.map(r => r.uuid)).not.toContain('user-0')
  expect(Date.parse((rows[0] as unknown as { timestamp: string }).timestamp)).toBeLessThan(START + 100 * HOUR)
})

it('answers nothing without a copy, and skips a torn last line', async () => {
  expect(await users(0)).toEqual([])
  fs.writeFileSync(file, `${JSON.stringify(row(1, 'user', 'kept'))}\n{"type":"user","te`)
  expect((await users(0)).map(r => r.uuid)).toEqual(['user-1'])
})
