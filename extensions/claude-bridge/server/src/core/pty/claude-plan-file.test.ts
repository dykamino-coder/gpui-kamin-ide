// Claude in Plan mode keeps its plan in a file on the server; the file tools of
// a chat run on the client. A call about that one file is answered here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { planFileCall } from './claude-plan-file'

let home: string
let plan: string
let transcript: string
const session = () => ({ jsonlWatcher: { getFilePath: () => transcript } }) as unknown as PtySession
const call = (tool: string, input: Record<string, unknown>) => planFileCall(session(), tool, input)?.content[0]!.text
const names = (planFilePath: string) =>
  fs.appendFileSync(
    transcript,
    JSON.stringify({ type: 'attachment', attachment: { type: 'plan_mode', planFilePath } }) + '\n',
  )

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-file-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', home)
  plan = path.join(home, 'plans', 'calm-river-otter.md')
  transcript = path.join(home, 'chat.jsonl')
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: 'plan it' } }) + '\n')
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

it('writes, changes and reads the plan the CLI named in this chat', () => {
  names(plan)
  expect(call('Write', { file_path: plan, content: '# Plan\n1. Build\n2. Test' })).toContain('was saved')
  expect(call('Edit', { file_path: plan, old_string: '2. Test', new_string: '2. Ship' })).toContain('was updated')
  expect(fs.readFileSync(plan, 'utf8')).toBe('# Plan\n1. Build\n2. Ship')
  expect(call('Read', { file_path: plan, offset: 2, limit: 1 })).toBe('2\t1. Build')
  expect(() => call('Edit', { file_path: plan, old_string: 'none', new_string: 'x' })).toThrow('was not found')
  expect(() => call('Edit', { file_path: plan, old_string: '. ', new_string: ') ' })).toThrow('2 times')
  expect(call('Write', { file_path: plan.replace('.md', '-agent-a1.md'), content: 'part' })).toContain('was saved')
})

it('leaves every other file to the client: another chat, another folder, another tool', () => {
  const other = path.join(home, 'plans', 'wild-stone-fox.md')
  fs.mkdirSync(path.dirname(other), { recursive: true })
  fs.writeFileSync(other, 'secret')
  expect(call('Read', { file_path: other })).toBeUndefined()
  names(plan)
  for (const file of [
    other,
    path.join(home, 'plans', '..', 'settings.json'),
    path.join(home, 'x', 'calm-river-otter.md'),
    '/work/plans/a.md',
    undefined,
  ])
    expect(call('Read', { file_path: file })).toBeUndefined()
  expect(call('Bash', { file_path: plan })).toBeUndefined()
})
