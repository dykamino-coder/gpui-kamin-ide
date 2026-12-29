// agy died with steps in its journal that Bridge had not read: they join the
// chat's transcript without it, each once.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
