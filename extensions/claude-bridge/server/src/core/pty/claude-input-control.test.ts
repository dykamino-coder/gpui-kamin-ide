import { expect, it, vi } from 'vitest'

vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
import type { PtySession } from '../types/pty'
import { attachClaudeInputControl } from './claude-input-control'
import { observedClaudeMode } from './claude-permissions'

const RULE = '─'.repeat(84)
const screen = (mode: string) =>
  '\x1b[2J\x1b[H' + ['● done', '', RULE, '❯ ', RULE, `  ⏵⏵ ${mode} on (shift+tab to cycle)`].join('\r\n')

it("follows the mode on the screen of the chat's own process until it exits", async () => {
  let output: (data: string) => void = () => {}
  const exits: (() => void)[] = []
  const pty = {
    cols: 84,
    rows: 17,
    write: vi.fn(),
    onData: (listener: (data: string) => void) => void (output = listener),
    onExit: (listener: () => void) => void exits.push(listener),
  }
  const session = {
    id: 'mode',
    engine: 'claude',
    cliConversationId: 'c',
    state: 'running',
    pty,
  } as unknown as PtySession
  const input = attachClaudeInputControl(session, undefined)
  const draw = async (mode: string) => {
    output(screen(mode))
    await new Promise<void>((resolve) => input.flush(resolve))
  }
  await draw('auto mode')
  expect(observedClaudeMode(session)).toBe('auto')
  await draw('accept edits')
  expect(observedClaudeMode(session)).toBe('acceptEdits')
  for (const exit of exits) exit()
})
