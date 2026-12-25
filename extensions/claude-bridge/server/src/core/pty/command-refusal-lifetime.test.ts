// The compact refusal detector of a Claude session lives only as long as the
// /compact it watches: every outcome of the command disarms it, and it never
// keeps a terminal emulator of its own.
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'

const emulators = vi.hoisted(() => ({ made: 0 }))
vi.mock('@xterm/headless', async (original) => {
  const real = (await original<{ default: typeof import('@xterm/headless') }>()).default
  class Terminal extends real.Terminal {
    constructor(...args: ConstructorParameters<typeof real.Terminal>) {
      super(...args)
      emulators.made++
    }
  }
  return { default: { ...real, Terminal } }
})
vi.mock('./session-io', () => ({ sendToClient: () => true }))

import type { PtySession } from '../types/pty'
import { attachClaudeCommandReceipts } from './claude-command-receipts'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { SessionCliControl } from './session-cli-control'
import {
  cancelTerminalCommand,
  closeTerminalCommands,
  refuseTerminalCommand,
  settleTerminalCommand,
  trackTerminalCommand,
  untrackTerminalCommand,
} from './terminal-command-receipts'

const A = '0b6e1f1c-5a8a-4c4e-9d43-3f6a3c1f2b10'

function claudeSession() {
  const exits: (() => void)[] = []
  const dataListeners: unknown[] = []
  const session = {
    id: 's1',
    ws: null,
    pty: {
      cols: 120,
      rows: 40,
      onData: (cb: unknown) => (dataListeners.push(cb), { dispose() {} }),
      onExit: (cb: () => void) => (exits.push(cb), { dispose() {} }),
    },
  } as unknown as PtySession
  const screen = new TerminalInputScreen(claudeInputGrammar)
  const before = emulators.made
  attachClaudeCommandReceipts(session, screen)
  screen.output('\x1b[38;1H────────\x1b[39;1H❯ ')
  const flushed = () => new Promise<void>((resolve) => screen.flush(resolve))
  const stream = async (chunks: number) => {
    for (let i = 0; i < chunks; i++) screen.output(`\x1b[${(i % 30) + 2};1Hanswer ${i} ${'x'.repeat(60)}\x1b[K`)
    await flushed()
  }
  return {
    session,
    screen,
    stream,
    flushed,
    extraEmulators: () => emulators.made - before,
    dataListeners,
    exit: () => exits.forEach((exit) => exit()),
  }
}

const outcomes: [string, (session: PtySession) => void][] = [
  ['completed', (s) => settleTerminalCommand(s, 'compact', A)],
  ['refused by another observer', (s) => refuseTerminalCommand(s, 'compact', 'no', 'c1')],
  ['cancelled', (s) => cancelTerminalCommand(s, 'compact', 'c1')],
  ['dropped before delivery', (s) => untrackTerminalCommand(s, 'c1')],
  ['session stopped', (s) => closeTerminalCommands(s)],
  ['engine retired', (s) => new SessionCliControl(s).retire()],
]

describe('Claude compact refusal detector lifetime', () => {
  it('uses the session screen model: no second emulator, no PTY listener of its own', () => {
    const t = claudeSession()
    expect(t.extraEmulators()).toBe(0)
    expect(t.dataListeners).toHaveLength(0)
    t.exit()
  })

  it.each(outcomes)('reads no screen rows per chunk after the /compact is %s', async (_name, outcome) => {
    const t = claudeSession()
    try {
      trackTerminalCommand(t.session, 'c1', '/compact', 1)
      await t.flushed()
      const armed = t.screen.stats.refusalRows
      expect(armed).toBeGreaterThan(0)
      outcome(t.session)
      const before = t.screen.stats.refusalRows
      await t.stream(300)
      expect(t.screen.stats.refusalRows - before).toBe(0)
    } finally {
      t.exit()
    }
  })

  it('a session with no pending command reads nothing for the detector', async () => {
    const t = claudeSession()
    try {
      await t.stream(300)
      expect(t.screen.stats.refusalRows).toBe(0)
      expect(t.screen.stats.chunks).toBe(301)
    } finally {
      t.exit()
    }
  })

  it('PTY exit disarms a pending command', async () => {
    const t = claudeSession()
    trackTerminalCommand(t.session, 'c1', '/compact', 1)
    await t.flushed()
    t.exit()
    const before = t.screen.stats.refusalRows
    await t.stream(50)
    expect(t.screen.stats.refusalRows).toBe(before)
  })
})
