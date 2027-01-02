// Project long histories in bounded windows, including after rewrites and rewind.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityTranscript } from './antigravity-transcript'

const STEPS = 6000
/** Records the projection may keep in memory, whatever the history length. */
const RESIDENT_LIMIT = 4096

let root: string
let input: string
let output: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ledger-'))
  input = path.join(root, 'transcript.jsonl')
  output = path.join(root, 'projected.jsonl')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const line = (index: number, type: string, content: string, at = '2026-12-01T00:00:00Z') =>
  JSON.stringify({ step_index: index, source: 'MODEL', type, status: 'DONE', created_at: at, content }) + '\n'
const turn = (index: number) =>
  index % 2 === 0 ? line(index, 'USER_INPUT', `question ${index}`) : line(index, 'PLANNER_RESPONSE', `answer ${index}`)
const history = (count: number) => Array.from({ length: count }, (_, i) => turn(i)).join('')

type Row = { type: string; uuid: string; parentUuid: string | null; message?: { content: { text?: string }[] } }
const rows = (): Row[] =>
  fs
    .readFileSync(output, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((text) => JSON.parse(text) as Row)
    .filter((row) => row.type === 'user' || row.type === 'assistant')
const text = (row: Row) => row.message?.content[0]?.text

function project(): AntigravityTranscript {
  const mapper = new AntigravityTranscript(input, output, 'native', () => {})
  mapper.drain()
  return mapper
}

describe('Antigravity step ledger of a long history', () => {
  it('keeps a bounded window of steps in memory while projecting and after resume', () => {
    fs.writeFileSync(input, history(STEPS))
    const first = project()
    expect(rows()).toHaveLength(STEPS)
    expect(first.residentSteps).toBeLessThanOrEqual(RESIDENT_LIMIT)
    const resumed = new AntigravityTranscript(input, output, 'native', () => {})
    expect(resumed.residentSteps).toBeLessThanOrEqual(RESIDENT_LIMIT)
    resumed.drain()
    expect(rows()).toHaveLength(STEPS)
  })

  it('still recognises an old step written again, and follows a /rewind far back', () => {
    fs.writeFileSync(input, history(STEPS))
    project()
    const before = rows()
    // A repeated old line is not a new step.
    fs.appendFileSync(input, turn(5))
    expect(project().residentSteps).toBeLessThanOrEqual(RESIDENT_LIMIT)
    expect(rows()).toHaveLength(STEPS)
    // /rewind to the message at step 10: agy appends the new one at that index.
    fs.appendFileSync(
      input,
      line(10, 'USER_INPUT', 'again', '2026-12-02T00:00:00Z') + line(11, 'PLANNER_RESPONSE', 'again answer'),
    )
    const rewound = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    mapper.rewound = rewound
    mapper.drain()
    expect(rewound).toHaveBeenCalled()
    expect(mapper.residentSteps).toBeLessThanOrEqual(RESIDENT_LIMIT)
    const after = rows()
    const again = after.find((row) => text(row) === 'again')!
    expect(again.parentUuid).toBe(before.find((row) => text(row) === 'question 10')!.parentUuid)
    expect(after.find((row) => text(row) === 'again answer')!.parentUuid).toBe(again.uuid)
    // The steps from 10 on belong to the branch left behind: step 12 is new again.
    fs.appendFileSync(input, line(12, 'USER_INPUT', 'next'))
    project()
    expect(rows().filter((row) => text(row) === 'next')).toHaveLength(1)
  })

  it('reads a rewritten long file again and projects only the steps after the rewind point', () => {
    fs.writeFileSync(input, history(STEPS))
    const mapper = project()
    const kept = STEPS - 1000
    fs.writeFileSync(input, history(kept))
    for (let before = -1; before !== mapper.bytesRead;) {
      before = mapper.bytesRead
      mapper.drain()
      expect(mapper.residentSteps).toBeLessThanOrEqual(RESIDENT_LIMIT)
    }
    fs.appendFileSync(input, line(kept, 'USER_INPUT', 'after rewrite'))
    mapper.drain()
    const out = rows()
    expect(out).toHaveLength(STEPS + 1)
    expect(text(out.at(-1)!)).toBe('after rewrite')
    // And a later resume still knows every kept step.
    fs.appendFileSync(input, turn(3))
    project()
    expect(rows()).toHaveLength(STEPS + 1)
  })
})

it('retains orphan steps when the projection and cursor are both absent, but stops on EIO', () => {
  fs.writeFileSync(input, history(2))
  project()
  const steps = output + '.steps'
  const saved = fs.readFileSync(steps)
  fs.unlinkSync(output)
  fs.unlinkSync(output + '.cursor')
  const stat = fs.statSync
  const spy = vi.spyOn(fs, 'statSync').mockImplementation(
    new Proxy(stat, {
      apply(target, self, args) {
        if (args[0] === steps) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return Reflect.apply(target, self, args)
      },
    }),
  )
  try {
    expect(project).toThrow('EIO')
    expect(fs.readFileSync(steps)).toEqual(saved)
    expect(fs.existsSync(output)).toBe(false)
  } finally {
    spy.mockRestore()
  }
  project()
  const dir = fs.readdirSync(root).find((entry) => entry.includes('.orphan-'))!
  expect(fs.readFileSync(path.join(root, dir, 'steps'))).toEqual(saved)
  expect(rows().map(text)).toEqual(['question 0', 'answer 1'])
})

it('keeps the offset and pending records after EIO in ledger flush', async () => {
  const { StepLedger } = await import('./antigravity-step-ledger')
  const file = output + '.steps'
  fs.writeFileSync(file, '0 a\n1 b\n')
  const ledger = StepLedger.load(file)
  ledger.set(2, { digest: 'c' })
  const spy = vi.spyOn(fs, 'statSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('EIO'), { code: 'EIO' })
  })
  try {
    expect(() => ledger.flush()).toThrow('EIO')
    expect(fs.readFileSync(file, 'utf8')).toBe('0 a\n1 b\n')
  } finally {
    spy.mockRestore()
  }
  ledger.flush()
  expect(fs.readFileSync(file, 'utf8')).toBe('0 a\n1 b\n2 c\n')
})

it.each(['{broken', '{}'])('resumes a damaged projection cursor and retains Bridge-only notes (%s)', async (bad) => {
  fs.writeFileSync(input, history(2))
  const original = project()
  original.note('fixture', 'info', 'retained note')
  const before = fs.readFileSync(output)
  const ledger = fs.readFileSync(output + '.steps')
  fs.writeFileSync(output + '.cursor', bad)
  fs.appendFileSync(input, turn(2))
  await new AntigravityTranscript(input, output, 'native', () => {}).restore()
  project()
  expect(rows().map(text)).toEqual(['question 0', 'answer 1', 'question 2'])
  expect(fs.readFileSync(output, 'utf8').match(/retained note/g)).toHaveLength(1)
  const saved = fs.readdirSync(path.dirname(output)).find((f) => f.startsWith(path.basename(output) + '.damaged-'))!
  const dir = path.join(path.dirname(output), saved)
  expect(fs.readFileSync(path.join(dir, 'projection'))).toEqual(before)
  expect(fs.readFileSync(path.join(dir, 'cursor'), 'utf8')).toBe(bad)
  expect(fs.readFileSync(path.join(dir, 'steps'))).toEqual(ledger)
})

it('keeps a damaged cursor in place on a failed ledger read and retries recovery', async () => {
  fs.writeFileSync(input, history(2))
  project()
  fs.writeFileSync(output + '.cursor', '{')
  const open = fs.openSync
  const spy = vi.spyOn(fs, 'openSync').mockImplementation(
    new Proxy(open, {
      apply(target, self, args) {
        if (args[0] === output + '.steps') throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return Reflect.apply(target, self, args)
      },
    }),
  )
  try {
    await expect(new AntigravityTranscript(input, output, 'native', () => {}).restore()).rejects.toThrow('EIO')
    expect(fs.readFileSync(output + '.cursor', 'utf8')).toBe('{')
  } finally {
    spy.mockRestore()
  }
  await new AntigravityTranscript(input, output, 'native', () => {}).restore()
  expect(rows().map(text)).toEqual(['question 0', 'answer 1'])
})

it('replays a refused first step exactly once even on the same mapper', () => {
  fs.writeFileSync(input, history(1))
  const mapper = new AntigravityTranscript(input, output, 'native', () => {})
  const spy = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
  })
  try {
    expect(() => mapper.drain()).toThrow('ENOSPC')
  } finally {
    spy.mockRestore()
  }
  mapper.drain()
  fs.appendFileSync(input, turn(1))
  mapper.drain()
  project()
  expect(rows().map(text)).toEqual(['question 0', 'answer 1'])
})

it('discards a partial output suffix when cursor publication failed', () => {
  fs.writeFileSync(input, history(1))
  const mapper = project()
  fs.appendFileSync(input, turn(1))
  const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
  })
  try {
    expect(() => mapper.drain()).toThrow('ENOSPC')
  } finally {
    rename.mockRestore()
  }
  mapper.turnStarted()
  mapper.drain()
  project()
  expect(rows().map(text)).toEqual(['question 0', 'answer 1'])
})

it('retries the same observation after the disk refused it', () => {
  fs.writeFileSync(input, history(1))
  const mapper = project()
  const before = fs.readFileSync(output, 'utf8')
  const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((fd, line) => {
    // Refuse the journal entry itself, before the separate cursor write.
    expect(fd).toBeTypeOf('number')
    expect(JSON.parse(String(line))).toMatchObject({ type: 'ai-title', aiTitle: 'retry title' })
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
  })
  try {
    expect(() => mapper.title('retry title')).toThrow('ENOSPC')
  } finally {
    write.mockRestore()
  }
  expect(fs.readFileSync(output, 'utf8')).toBe(before)
  mapper.title('retry title')
  const saved = fs.readFileSync(output, 'utf8')
  expect(JSON.parse(saved.slice(before.length))).toMatchObject({ type: 'ai-title', aiTitle: 'retry title' })
  project().title('retry title')
  expect(fs.readFileSync(output, 'utf8')).toBe(saved)
})
