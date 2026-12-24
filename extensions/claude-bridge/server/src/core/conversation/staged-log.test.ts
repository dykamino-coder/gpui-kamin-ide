import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { appendSingleEngineSwitch, buildSwitchEntry } from './switch-record'
import { dropStagedLog, seedUnifiedLog, stageUnifiedLog } from './switched-log'

let dir: string
let source: string
const log = (name: string) => path.join(dir, name, 'unified.jsonl')
const rows = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => `${JSON.stringify({ uuid: `r${from + i}`, text: 'y'.repeat(300) })}\n`).join(
    '',
  )
const switchModel = (afterByte: number) =>
  appendSingleEngineSwitch(
    source,
    afterByte,
    buildSwitchEntry({
      from: { engine: 'claude', model: 'sonnet' },
      to: { engine: 'claude', model: 'opus', label: 'opus' },
      sessionId: 's1',
    }),
  )

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-log-'))
  source = path.join(dir, 'chat.jsonl')
  fs.writeFileSync(source, rows(0, 5000))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

/** The log begun before the switch is the one written at once. */
async function sameLog(change: () => void) {
  const staged = await stageUnifiedLog(log('staged'), source)
  change()
  const inserted = seedUnifiedLog(log('staged'), source, source, staged)
  expect(inserted).toEqual(seedUnifiedLog(log('direct'), source))
  expect(fs.readFileSync(log('staged')).equals(fs.readFileSync(log('direct')))).toBe(true)
  return inserted
}

it('adds what the transcript gained after the first part, without its torn last line', async () => {
  await sameLog(() => fs.appendFileSync(source, `${rows(5000, 20)}{"torn":`))
  expect(fs.readdirSync(path.dirname(log('staged')))).toEqual(['unified.jsonl'])
})

it('puts model switches before, at and after the end of the first part in their places', async () => {
  const end = fs.statSync(source).size
  switchModel(Buffer.byteLength(rows(0, 2000)))
  switchModel(end)
  const inserted = await sameLog(() => {
    fs.appendFileSync(source, rows(5000, 20))
    switchModel(fs.statSync(source).size)
  })
  expect(inserted.map(({ at }) => at)).toEqual([Buffer.byteLength(rows(0, 2000)), end, fs.statSync(source).size])
})

it('drops a first part the transcript no longer begins with', async () => {
  await sameLog(() => fs.writeFileSync(source, rows(9000, 5100)))
})

it('leaves nothing behind when the switch fails', async () => {
  dropStagedLog(await stageUnifiedLog(log('staged'), source))
  expect(fs.readdirSync(path.dirname(log('staged')))).toEqual([])
})
