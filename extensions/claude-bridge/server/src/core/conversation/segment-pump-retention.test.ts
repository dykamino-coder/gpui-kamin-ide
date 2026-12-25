// Проверяет освобождение меток ошибок после commit и дедупликацию при повторе записи.
import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SegmentPump } from './segment-pump'
import { skippedLinesPath } from './skipped-lines'
import { UnifiedLog } from './unified-log'

vi.mock('../logging', () => ({ warnLog: vi.fn(), infoLog: vi.fn() }))
const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  UnifiedLog.resetForTests()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('releases committed error markers while deduplicating a failed append retry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-pump-retention-'))
  roots.push(root)
  const file = path.join(root, 'A.jsonl')
  const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
  const corrupt = vi.fn()
  const pump = new SegmentPump({ dir: root, log, from: { file, pos: 0 }, since: 0, onCorruptLine: corrupt })
  // These sets are the retained-memory contract, independent of GC timing.
  const { skipped: markers } = pump as unknown as { skipped: { kept: Set<string>; reported: Set<string> } }
  const bad = '{broken}\n'
  const valid = JSON.stringify({ type: 'user', uuid: 'after', message: { role: 'user', content: 'ok' } }) + '\n'
  fs.writeFileSync(file, bad.repeat(1_000) + valid)
  vi.spyOn(log, 'append').mockImplementationOnce(() => {
    throw new Error('temporary append failure')
  })
  expect(() => pump.flush()).toThrow('temporary append failure')
  expect(pump.at.pos).toBe(0)
  expect(markers.kept.size).toBe(1_000)
  expect(markers.reported.size).toBe(1_000)
  pump.flush()
  expect(corrupt).toHaveBeenCalledTimes(1_000)
  expect(fs.readFileSync(skippedLinesPath(log.file), 'utf8').trim().split('\n')).toHaveLength(1_000)
  expect(pump.at.pos).toBe(fs.statSync(file).size)
  expect(markers.kept.size).toBe(0)
  expect(markers.reported.size).toBe(0)
})
