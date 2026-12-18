import { testDirectorySync } from '../../../test-support/test-directory.mts'
// A slash command Bridge types on its own is journaled with its cause; the
// argument (model id, level) and ordinary text never reach the file.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bridgeWrite, slashCommandOf } from './bridge-command-journal'
import { changeClaudeSettings } from './claude-turn'
import type { PtySession } from '../types/pty'

vi.mock('./model-selection', () => ({ rememberModelSelection: vi.fn() }))

let directory: string
beforeEach(() => {
  directory = testDirectorySync(path.join(process.env.BRIDGE_TEST_TMP || os.tmpdir(), 'bridge-command-'))
  vi.stubEnv('BRIDGE_LIFECYCLE_LOG_DIR', directory)
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(directory, { recursive: true, force: true })
})

const rows = () => {
  const file = path.join(directory, 'lifecycle.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

it('names the command a write starts with, after Ctrl+U', () => {
  expect(slashCommandOf('\x15/model claude-opus-5-5\r')).toBe('model')
  expect(slashCommandOf('\x15/effort high\r')).toBe('effort')
  expect(slashCommandOf('\x15/mcp\r')).toBe('mcp')
  expect(slashCommandOf('/login\r')).toBe('other')
  expect(slashCommandOf('hello /model x')).toBeNull()
  expect(slashCommandOf('\x03')).toBeNull()
})

it('a model picked in the chat types no /model into the CLI, so nothing is journaled', async () => {
  const written: string[] = []
  const pty = { onData: () => ({ dispose: () => {} }) }
  const session = {
    id: 's1',
    cliConversationId: 'conv-1',
    isRestarting: false,
    model: 'a',
    pty,
  } as unknown as PtySession
  const outcome = await changeClaudeSettings(session, { model: 'claude-private-model' }, (text) =>
    bridgeWrite('s1', text, 'session:change-model', (t) => {
      written.push(t)
      return true
    }),
  )
  expect(outcome).toMatchObject({ kind: 'restart', model: 'claude-private-model' })
  expect(written).toEqual([])
  expect(rows()).toEqual([])
})
it('records a refused write and skips text that is not a command', () => {
  expect(bridgeWrite('s2', '\x15/effort max\r', 'pending-effort', () => false)).toBe(false)
  expect(bridgeWrite('s2', 'plain text\r', 'pending-effort', () => true)).toBe(true)
  const all = rows()
  expect(all).toHaveLength(1)
  expect(all[0]).toMatchObject({ command: 'effort', cause: 'pending-effort', written: false })
  expect(JSON.stringify(all)).not.toMatch(/max|plain/)
})
