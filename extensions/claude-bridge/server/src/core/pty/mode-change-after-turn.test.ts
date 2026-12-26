// Live on 6.3.274 with a real console: 5 of 12 messages sent right after a pick
// of Manual ran their command without a question.
import { afterEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => [] as unknown[])
vi.mock('./permission-modes', async (original) => ({
  ...(await original<typeof import('./permission-modes')>()),
  modeChangeIdle: () => true,
}))
vi.mock('./permission-selections', async (original) => ({
  ...(await original<typeof import('./permission-selections')>()),
  retainModeSelection: () => undefined,
}))
vi.mock('./session-io', () => ({ sendToClient: (_ws: unknown, message: unknown) => sent.push(message) }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))

import type { PtySession } from '../types/pty'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { attachClaudeModeControl, changeClaudeModeInPlace, claudeScreenMode } from './claude-mode-switch'
import { noteLaunchedClaudeMode } from './claude-permissions'
import { submitTextToSession } from './session-submit'

const RULE = '─'.repeat(84)
const IDLE = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const frame = (footer: string) => ['● working', '', RULE, '❯ ', RULE, footer].join('\r\n')

let screen: TerminalInputScreen | undefined
afterEach(() => {
  screen?.dispose()
  sent.length = 0
})

async function editor(first: string) {
  const target = (screen = new TerminalInputScreen(claudeInputGrammar))
  target.resize(84, 17)
  const draw = async (data: string) => {
    target.output(data)
    await new Promise<void>((resolve) => target.flush(resolve))
  }
  await draw('\x1b[2J\x1b[H' + frame(first))
  return { screen: target, draw }
}

it('sees the turn end after a resize had the editor drawn in full while it was busy', async () => {
  const { screen, draw } = await editor(IDLE)
  screen.resize(83, 17)
  screen.resize(84, 17)
  await draw('\x1b[2J\x1b[H' + frame(`${IDLE} · esc to interrupt`))
  expect(screen.current).toMatchObject({ kind: 'busy', complete: true })
  // The CLI writes only what changed: an answer row, then its service area.
  await draw('\x1b[1;1H\x1b[2K● done')
  await draw(`\x1b[6;1H\x1b[2K${IDLE}`)
  expect(screen.current).toMatchObject({ kind: 'composer', complete: true })
  await draw('\x1b[6;1H\x1b[2K  ⏵⏵ auto mode on (shift+tab to cycle)')
  expect(screen.current).toMatchObject({ kind: 'composer', complete: true })
  expect(claudeScreenMode(screen.lines)).toBe('auto')
})

it('does not take an answer row for the end of the turn', async () => {
  const { screen, draw } = await editor(`${IDLE} · esc to interrupt`)
  await draw('\x1b[1;1H\x1b[2K● esc is gone')
  expect(screen.current.kind).toBe('busy')
})

it('gives a message back when the picked mode was not reached', async () => {
  const { screen } = await editor(IDLE)
  const session = {
    id: 's',
    engine: 'claude',
    tokenId: 't',
    cliConversationId: 'c',
    state: 'running',
  } as unknown as PtySession
  noteLaunchedClaudeMode(session, ['--dangerously-skip-permissions'])
  const pty = {
    write: vi.fn(),
    cols: 100,
    rows: 40,
    resize: () => undefined,
    onExit: () => ({ dispose: () => undefined }),
  }
  attachClaudeModeControl(session, screen, pty)
  await new Promise<void>((resolve) => screen.flush(resolve))
  screen.output(`\x1b[6;1H\x1b[2K${IDLE}`)
  await new Promise<void>((resolve) => screen.flush(resolve))
  pty.write.mockImplementation(() => {
    throw new Error('gone')
  })
  const change = changeClaudeModeInPlace(session, 'default')
  submitTextToSession(session, 'delete it', 'message-1')
  expect(await change).toBe(false)
  await vi.waitFor(() =>
    expect(sent).toContainEqual(
      expect.objectContaining({
        id: 'message-1',
        state: 'cancelled',
        rejected: true,
        warning: expect.stringContaining('did not confirm the permission mode'),
      }),
    ),
  )
})
