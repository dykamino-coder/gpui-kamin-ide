import { testDirectorySync } from '../../../test-support/test-directory.mts'
// A native transcript rewritten under the pump (the resume-time tail repair
// drops a line before the copied offset) must not cost the records after it.
// Live 1.0.164: the first user message after a resume was in the CLI journal
// and missing from the conversation log, so the chat never showed it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SegmentPump, type PumpPosition } from './segment-pump'
import { UnifiedLog } from './unified-log'

vi.mock('../logging', () => ({ warnLog: vi.fn(), infoLog: vi.fn(), debugLog: vi.fn(), errorLog: vi.fn() }))

const roots: string[] = []
afterEach(() => {
  UnifiedLog.resetForTests()
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
})

function tmp(): string {
  const r = testDirectorySync(path.join(os.tmpdir(), 'bridge-pump-rw-'))
  roots.push(r)
  return r
}

const row = (fields: Record<string, unknown>) => JSON.stringify(fields) + '\n'
const user = (uuid: string, parentUuid: string | null, text: string) =>
  row({ type: 'user', uuid, parentUuid, message: { role: 'user', content: text } })
// The CLI's bookkeeping lines carry no uuid; only the pump position keeps them single.
const cost = (n: number) => row({ type: 'cost-state', totalCostUSD: n })
// A placeholder the repair drops: its message id is not an API id.
const synthetic = row({
  type: 'assistant',
  uuid: 'syn',
  parentUuid: 'u1',
  message: {
    id: 'b6f0c3a3-0000-0000-0000-000000000000',
    role: 'assistant',
    content: [{ type: 'text', text: 'x'.repeat(300) }],
  },
})

const logLines = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { type: string; uuid?: string; message?: { content?: unknown } })

function pumpOver(dir: string, log: UnifiedLog, from: PumpPosition) {
  let at = from
  const pump = new SegmentPump({ dir, log, from, since: 0, onProgress: (p) => (at = p) })
  return { pump, at: () => at }
}

describe('segment pump over a rewritten transcript', () => {
  it('copies the user message written after a repair shortened the copied part', () => {
    const dir = tmp()
    const native = path.join(dir, 'S.jsonl')
    fs.writeFileSync(native, user('u1', null, 'first') + synthetic + user('u2', 'syn', 'second') + cost(1))
    const log = new UnifiedLog(path.join(dir, 'out', 'C.jsonl'))
    const first = pumpOver(dir, log, { file: null, pos: 0 })
    first.pump.flush()
    const saved = first.at()

    // Resume: the repair drops the synthetic line and re-parents u2 onto u1,
    // then the CLI writes the new prompt. A new pump starts from the manifest.
    fs.writeFileSync(native, user('u1', null, 'first') + user('u2', 'u1', 'second') + cost(1))
    fs.appendFileSync(native, user('u3', 'u2', 'LIVE first message after resume') + cost(2))
    UnifiedLog.resetForTests()
    const second = pumpOver(dir, new UnifiedLog(log.file), saved)
    second.pump.flush()

    const rows = logLines(log.file)
    expect(rows.filter((r) => r.uuid === 'u3')).toHaveLength(1)
    // Bookkeeping copied once: the anchor found the copied line again.
    expect(rows.filter((r) => r.type === 'cost-state')).toHaveLength(2)
    expect(second.at().pos).toBe(fs.statSync(native).size)
  })

  it('recovers a position saved without an anchor that now falls inside a line', () => {
    const dir = tmp()
    const native = path.join(dir, 'S.jsonl')
    const before = user('u1', null, 'first') + synthetic + user('u2', 'syn', 'second')
    fs.writeFileSync(native, before)
    const log = new UnifiedLog(path.join(dir, 'out', 'C.jsonl'))
    pumpOver(dir, log, { file: null, pos: 0 }).pump.flush()

    fs.writeFileSync(native, user('u1', null, 'first') + user('u2', 'u1', 'second'))
    fs.appendFileSync(native, user('u3', 'u2', 'LIVE first message after resume'))
    UnifiedLog.resetForTests()
    // A manifest written by an older server: offset only.
    const legacy: PumpPosition = { file: native, pos: Buffer.byteLength(before) }
    pumpOver(dir, new UnifiedLog(log.file), legacy).pump.flush()

    expect(logLines(log.file).filter((r) => r.uuid === 'u3')).toHaveLength(1)
  })

  it('reads on without re-copying when nothing was rewritten', () => {
    const dir = tmp()
    const native = path.join(dir, 'S.jsonl')
    fs.writeFileSync(native, user('u1', null, 'first') + cost(1))
    const log = new UnifiedLog(path.join(dir, 'out', 'C.jsonl'))
    const first = pumpOver(dir, log, { file: null, pos: 0 })
    first.pump.flush()
    fs.appendFileSync(native, user('u2', 'u1', 'second') + cost(2))
    UnifiedLog.resetForTests()
    pumpOver(dir, new UnifiedLog(log.file), first.at()).pump.flush()

    const rows = logLines(log.file)
    expect(rows.map((r) => r.uuid ?? r.type)).toEqual(['u1', 'cost-state', 'u2', 'cost-state'])
  })
})
