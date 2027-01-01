import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { CodexNavigationProjection } from './codex-navigation-projection'
import { copyThreadTranscript } from './codex-thread-branch'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-rewrite-'))
  file = path.join(dir, 't1.jsonl')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const row = (uuid: string, turnId: string, type = 'assistant', text = '') =>
  JSON.stringify({ type, uuid, turnId, sessionId: 't1', text })
const cost = JSON.stringify({ type: 'system', subtype: 'api_usage', uuid: 'cost', turnId: 'two' })
const history = () => [row('a', 'one', 'user'), row('b', 'one'), row('c', 'two', 'user'), cost, row('d', 'three')]
const save = (rows: string[], end = '\n') => fs.writeFileSync(file, rows.join('\n') + end)
const read = (name = file) => fs.readFileSync(name, 'utf8')
const projection = (reset: (parent: string | null) => void = () => {}) =>
  new CodexNavigationProjection({} as PtySession, file, reset)

it('removes the turn and everything after it but the accounting', async () => {
  save(history())
  const reset = vi.fn()
  const change = projection(reset)
  expect(await change.prepare('two')).toEqual(['two', 'three'])
  expect(read()).toBe(history().join('\n') + '\n')
  await change.apply()
  const kept = [...history().slice(0, 2), cost].join('\n') + '\n'
  expect(read()).toBe(kept)
  expect(reset).toHaveBeenLastCalledWith('b', ['two', 'three'])
  // Repeated after a crash: a row written since then stays.
  fs.appendFileSync(file, `${row('e', 'four')}\n`)
  await change.apply()
  expect(read()).toBe(`${kept}${row('e', 'four')}\n`)
})

it('keeps a torn row before the cut, and ends the last row', async () => {
  save([history()[0]!, '{"type":"assi', ...history().slice(2, 4)], '')
  const change = projection()
  await change.prepare('two')
  await change.apply()
  expect(read()).toBe([history()[0], '{"type":"assi', cost, ''].join('\n'))
})

it('changes nothing when the turn is not in the transcript', async () => {
  save(history())
  await expect(projection().prepare('five')).rejects.toThrow('History was not changed')
  expect(fs.readdirSync(dir)).toEqual(['t1.jsonl'])
})

it('finishes a return that an earlier server version prepared', async () => {
  save(history())
  const prefix = `${history()[0]}\n`
  fs.writeFileSync(`${file}.navigation-projection`, JSON.stringify({ prefix, affected: [] }))
  await projection().apply()
  expect(read()).toBe(prefix)
})

it('copies a branch with its own id, and starts empty without rows', async () => {
  save([...history(), '{"torn'])
  await copyThreadTranscript(file, 't1', 't2')
  const copy = read(path.join(dir, 't2.jsonl'))
  expect(copy).toBe(read().replaceAll('"sessionId":"t1"', '"sessionId":"t2"'))
  await copyThreadTranscript(path.join(dir, 'none.jsonl'), 'none', 't3')
  expect(read(path.join(dir, 't3.jsonl'))).toBe('')
  expect(fs.readdirSync(dir).sort()).toEqual(['t1.jsonl', 't2.jsonl', 't3.jsonl'])
})

it('leaves the server free between the pieces of a long chat', async () => {
  const long = Array.from({ length: 400 }, (_, n) => row(`l${n}`, 'one', 'assistant', 'x'.repeat(20_000)))
  save([...long, ...history().slice(2)])
  let turns = 0
  let running = true
  const tick = () => {
    turns++
    if (running) setImmediate(tick)
  }
  setImmediate(tick)
  const change = projection()
  await change.prepare('two')
  const preparing = turns
  await copyThreadTranscript(file, 't1', 't2')
  running = false
  expect(preparing).toBeGreaterThan(8)
  expect(turns - preparing).toBeGreaterThan(8)
})

it('leaves nothing of a copy that could not be put in its place', async () => {
  save(history())
  const refused = vi.spyOn(fs.promises, 'rename').mockRejectedValue(new Error('the disk said no'))
  await expect(copyThreadTranscript(file, 't1', 't2')).rejects.toThrow('the disk said no')
  refused.mockRestore()
  expect(fs.readdirSync(dir)).toEqual(['t1.jsonl'])
})
