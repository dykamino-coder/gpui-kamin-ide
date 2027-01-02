// agy died with steps in its journal that Bridge had not read: they join the
// chat's transcript without it, each once.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setImmediate as turn } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { completeAntigravityTranscript } from './antigravity-complete-transcript'
import { AntigravityTranscript } from './antigravity-transcript'
import { noteTranscript } from './antigravity-transcript-path'

const id = '11111111-2222-4333-8444-555555555555'
let root: string
let settingsDir: string
let journal: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-complete-'))
  settingsDir = path.join(root, 'session')
  fs.mkdirSync(settingsDir)
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(root, 'home'))
  journal = noteTranscript(path.join(root, 'home', '.gemini', 'antigravity-cli'), settingsDir, id)
  fs.mkdirSync(path.dirname(journal), { recursive: true })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const step = (index: number, type: string, content: string) =>
  JSON.stringify({
    step_index: index,
    source: 'MODEL',
    type,
    status: 'DONE',
    created_at: '2026-12-01T00:00:00Z',
    content,
  }) + '\n'
const output = () => nativeTranscriptPath({ settingsDir, nativeId: id })!
const said = () =>
  fs
    .readFileSync(output(), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((row) => row.type === 'user' || row.type === 'assistant')
    .map((row) => row.message.content[0].text ?? row.message.content)

it('adds what agy recorded after the last step Bridge read, once', async () => {
  fs.writeFileSync(journal, step(0, 'USER_INPUT', 'first') + step(1, 'PLANNER_RESPONSE', 'answer'))
  fs.mkdirSync(path.dirname(output()), { recursive: true })
  new AntigravityTranscript(journal, output(), id, () => {}).drain()
  fs.appendFileSync(journal, step(2, 'USER_INPUT', 'second') + step(3, 'PLANNER_RESPONSE', 'half an ans'))

  await completeAntigravityTranscript(settingsDir, id)
  expect(said()).toEqual(['first', 'answer', 'second', 'half an ans'])
  await completeAntigravityTranscript(settingsDir, id)
  expect(said()).toEqual(['first', 'answer', 'second', 'half an ans'])
})

it('reads a journal longer than one piece to its end', async () => {
  const long = 'x'.repeat(20_000)
  fs.writeFileSync(journal, Array.from({ length: 400 }, (_, i) => step(i, 'PLANNER_RESPONSE', `${i} ${long}`)).join(''))
  await completeAntigravityTranscript(settingsDir, id)
  expect(said().map((words: string) => Number(words.split(' ')[0]))).toEqual(Array.from({ length: 400 }, (_, i) => i))
})

it('leaves a chat without a journal as it is', async () => {
  await completeAntigravityTranscript(settingsDir, id)
  await completeAntigravityTranscript(settingsDir, 'not-an-id')
  expect(fs.existsSync(output())).toBe(false)
})

const mediaStep = (...urls: string[]) =>
  JSON.stringify({
    ...JSON.parse(step(0, 'PLANNER_RESPONSE', 'answer')),
    media: urls.map((uri) => ({ uri, mime_type: 'image/png' })),
  }) +
  '\n' +
  step(1, 'USER_INPUT', 'next')
const blocks = () =>
  fs
    .readFileSync(output(), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((entry) => entry.type === 'assistant').message.content

// Оборвать и прежнюю синхронную петлю, иначе таймаут теста сам не получит управление.
function guard() {
  const drain = AntigravityTranscript.prototype.drain
  let passes = 0
  vi.spyOn(AntigravityTranscript.prototype, 'drain').mockImplementation(function (this: AntigravityTranscript) {
    if (++passes > 32) throw new Error('Repeated one native record')
    return drain.call(this)
  })
}

it.each(['sleeping', 'repair', 'migration'])(
  'continues past missing media and fills the slot on reopening (%s)',
  async (mode) => {
    const dir = path.resolve(path.dirname(journal), '../steps/0')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'missing.png')
    const input = mediaStep(pathToFileURL(file).href, 'data:image/png;base64,QQ==')
    fs.writeFileSync(journal, input)
    const preview = path.join(path.dirname(journal), 'transcript.jsonl')
    if (mode !== 'sleeping') {
      fs.writeFileSync(preview, step(0, 'PLANNER_RESPONSE', 'preview'))
      new AntigravityTranscript(mode === 'repair' ? journal : preview, output(), id, () => {}).title('keep')
      if (mode === 'repair') fs.writeFileSync(output() + '.cursor', '{')
      else fs.writeFileSync(preview, input)
    }
    guard()
    await completeAntigravityTranscript(settingsDir, id)
    expect(said()).toEqual(['answer', 'next'])
    expect(blocks()[1]).toMatchObject({ type: 'text', text: expect.stringContaining('unavailable') })
    expect(blocks()[2].source.data).toBe('QQ==')
    expect(fs.readFileSync(journal, 'utf8')).toBe(input)
    if (mode === 'migration') expect(fs.readFileSync(preview, 'utf8')).toBe(input)
    fs.writeFileSync(file, 'B')
    fs.appendFileSync(journal, step(2, 'PLANNER_RESPONSE', 'more'))
    await completeAntigravityTranscript(settingsDir, id)
    expect(said()).toEqual(['answer', 'next', 'more'])
    expect(blocks()[1].source.data).toBe('Qg==')
    if (mode !== 'sleeping') expect(fs.readFileSync(output(), 'utf8').match(/"keep"/g)).toHaveLength(1)
  },
)

it('gives the network a turn, keeps successes and ignores an expired response', async () => {
  const reply = () => new Response('net', { headers: { 'Content-Type': 'image/png' } })
  const late = Promise.withResolvers<Response>()
  const fetch = vi
    .fn()
    .mockImplementationOnce(async () => {
      await turn()
      return reply()
    })
    .mockRejectedValueOnce(new Error('offline'))
    .mockReturnValueOnce(late.promise)
  vi.stubGlobal('fetch', fetch)
  const input = mediaStep('https://example.invalid/a', 'https://example.invalid/b', 'https://example.invalid/c')
  fs.writeFileSync(journal, input)
  guard()
  await completeAntigravityTranscript(settingsDir, id)
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(said()).toEqual(['answer', 'next'])
  expect(blocks()[1].source.data).toBe('bmV0')
  expect(blocks().slice(2)).toEqual(Array(2).fill({ type: 'text', text: expect.stringContaining('unavailable') }))
  const committed = fs.readFileSync(output())
  late.resolve(reply())
  await turn()
  expect(fs.readFileSync(output())).toEqual(committed)
  fetch.mockRejectedValueOnce(new Error('offline')).mockImplementation(async () => reply())
  await completeAntigravityTranscript(settingsDir, id)
  expect(
    blocks()
      .slice(1)
      .map((b: { type: string }) => b.type),
  ).toEqual(['image', 'image', 'image'])
})

it('refuses a torn last step with a reason', async () => {
  fs.writeFileSync(journal, step(0, 'USER_INPUT', 'complete') + '{')
  await expect(completeAntigravityTranscript(settingsDir, id)).rejects.toThrow(/incomplete/)
  expect(said()).toEqual(['complete'])
})
