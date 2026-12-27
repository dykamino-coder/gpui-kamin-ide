import { it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { AntigravityTranscript } from './antigravity-transcript'
const dirs: string[] = []
function temporary() {
  const dir = fs.mkdtempSync(path.join(process.env.HOME!, 'ledger-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const step = (step_index: number, content: string) =>
  JSON.stringify({
    step_index,
    type: step_index % 2 ? 'PLANNER_RESPONSE' : 'USER_INPUT',
    source: 'MODEL',
    status: 'DONE',
    created_at: '2026-12-01T00:00:00Z',
    content,
  }) + '\n'
it.each(['output', 'ledger', 'observation'])('retry following refused %s write', async (kind) => {
  const dir = temporary()
  const input = path.join(dir, 'transcript.jsonl'),
    output = path.join(dir, 'out')
  const open = () => new AntigravityTranscript(input, output, 'n', () => {})
  fs.writeFileSync(input, step(0, 'first'))
  const m = open()
  m.drain()
  const second = step(1, 'answer')
  fs.appendFileSync(input, second)
  const write = vi.spyOn(fs, kind === 'ledger' ? 'appendFileSync' : 'writeFileSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
  })
  try {
    expect(() => m.drain()).toThrow('ENOSPC')
  } finally {
    write.mockRestore()
  }
  if (kind === 'observation') {
    expect(fs.readFileSync(output, 'utf8')).not.toContain('answer')
    expect((await m.observation()).caughtUp).toBe(false)
    return
  }
  m.drain()
  fs.appendFileSync(input, (kind === 'ledger' ? second : '') + step(2, 'next'))
  m.drain()
  open().drain()
  const rows = fs
    .readFileSync(output, 'utf8')
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x))
  expect(rows.map((r) => r.message.content[0].text)).toEqual(['first', 'answer', 'next'])
})

it.each(['partial append', 'cursor rename', 'branch replacement', 'native rewrite'])(
  'opens the last complete generation after failure during %s',
  (kind) => {
    const dir = temporary()
    const input = path.join(dir, 'transcript.jsonl'),
      output = path.join(dir, 'out')
    const open = () => new AntigravityTranscript(input, output, 'n', () => {})
    const first = step(0, 'first')
    fs.writeFileSync(input, first)
    const mapper = open()
    mapper.drain()
    const original = ['', '.steps', '.cursor'].map((side) => fs.readFileSync(output + side))
    const branch = kind === 'branch replacement' || kind === 'native rewrite'
    const next = branch ? step(0, 'fork') : step(1, 'answer')
    if (kind === 'native rewrite') fs.writeFileSync(input, next)
    else fs.appendFileSync(input, next)
    const rename = fs.renameSync
    const failure =
      kind === 'partial append'
        ? vi.spyOn(fs, 'appendFileSync').mockImplementationOnce((file, data) => {
            fs.writeFileSync(file, String(data).slice(0, 5), { flag: 'a' })
            throw new Error('ENOSPC')
          })
        : vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (to === output + '.cursor') throw new Error('ENOSPC')
            rename(from, to)
          })
    try {
      expect(() => mapper.drain()).toThrow('ENOSPC')
    } finally {
      failure.mockRestore()
    }
    const recovered = open()
    expect(['', '.steps', '.cursor'].map((side) => fs.readFileSync(output + side))).toEqual(original)
    recovered.drain()
    fs.appendFileSync(input, next + step(2, 'next'))
    open().drain()
    const rows = fs
      .readFileSync(output, 'utf8')
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x))
    expect(rows.map((r) => r.message.content[0].text)).toEqual(['first', branch ? 'fork' : 'answer', 'next'])
    expect(fs.readdirSync(dir).sort()).toEqual(['out', 'out.cursor', 'out.steps', 'transcript.jsonl'])
  },
)
