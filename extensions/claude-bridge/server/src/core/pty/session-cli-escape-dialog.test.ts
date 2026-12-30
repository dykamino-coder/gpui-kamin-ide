import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { SessionCliControl } from './session-cli-control'
import { writeInputToSession } from './session-io'
import { interruptClaudeTurn } from './claude-turn'
import { TerminalInputScreen } from './terminal-input-screen'
import { antigravityInputGrammar } from './antigravity-permission-mode'

// Stop and Escape in the chat are one path (session:interrupt). A dialog a CLI
// opens between turns (Claude's /mcp, agy's panels) holds the chat busy, and
// Escape from the console closes it; from the chat it sent Ctrl+C, which left
// the dialog open and the chat busy.
function fixture(engine: PtySession['engine'] = 'claude') {
  const write = vi.fn()
  const session = {
    id: 'escape',
    engine,
    state: 'running',
    pty: { write, onData: vi.fn(() => ({ dispose() {} })) },
    ws: { readyState: 1, bufferedAmount: 0, send: () => {} },
  } as unknown as PtySession
  const mod = {
    holdsWhileBusy: true,
    healthy: () => true,
    whenEmpty: () => {},
    submit: vi.fn(() => true),
    withdrawSubmission: vi.fn(() => true),
    abort: vi.fn(() => true),
    onTurn: (_: string | null) => {},
    onUnavailable: () => {},
    onUncertain: () => {},
  } as unknown as CliModTransport
  const stop = () =>
    interruptClaudeTurn(
      session.id,
      () => session,
      (_id, data) => writeInputToSession(session, data),
    )
  return { write, session, mod, stop }
}

describe('Stop or Escape from the chat while a CLI dialog holds it', () => {
  it('closes a dialog the Claude CLI opened between turns (/mcp) with Escape', () => {
    const f = fixture()
    const control = new SessionCliControl(f.session, f.mod)
    try {
      f.mod.onTurn(null)
      f.mod.onInputState?.('dialog')
      f.stop()
      expect(f.write).toHaveBeenCalledExactlyOnceWith('\x1b')
      expect(f.mod.abort).not.toHaveBeenCalled()
    } finally {
      control.close()
    }
  })

  it('still interrupts a turn whose permission question is open', () => {
    const f = fixture()
    const control = new SessionCliControl(f.session, f.mod)
    try {
      f.mod.onTurn('turn-a')
      f.mod.onInputState?.('dialog')
      f.stop()
      expect(f.mod.abort).toHaveBeenCalledWith('turn-a', expect.any(Function))
      expect(f.write).not.toHaveBeenCalledWith('\x1b')
    } finally {
      control.close()
    }
  })

  it('closes an Antigravity panel shown on its screen between turns the same way', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const f = fixture('antigravity')
    const screen = new TerminalInputScreen(antigravityInputGrammar)
    const control = new SessionCliControl(f.session, undefined, undefined, { inputScreen: screen, holdQueue: true })
    try {
      control.nativeStatus('idle')
      screen.output('\x1b[H\x1b[2J> first question\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel')
      await new Promise<void>((resolve) => screen.flush(resolve))
      expect(screen.current.kind).toBe('panel')
      f.stop()
      expect(f.write.mock.calls).toEqual([['\x1b']])
    } finally {
      control.close()
      screen.dispose()
      vi.useRealTimers()
    }
  })

  it.each([
    [
      '/mcp server list',
      'MCP Servers\r\n  bridge initializing... esc to cancel\r\n  ✓ bridge  Tools: Read\r\nKeyboard: esc Exit',
    ],
    [
      '/mcp after a resize',
      'MCP Servers\r\n  ✓ bridge  Tools: Read\r\n\r\nKeyboard: ↑/↓ Navigate  enter Actions  esc Exit',
    ],
    ['a picker under the editor', '────────\r\n> \r\n────────\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel'],
    ['a scrolled view', 'Tools of bridge\r\n  Read\r\n↑/↓ Scroll  esc Close'],
  ])('recognises the Antigravity %s as a panel the chat can close', async (_name, painted) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const f = fixture('antigravity')
    const screen = new TerminalInputScreen(antigravityInputGrammar)
    const control = new SessionCliControl(f.session, undefined, undefined, { inputScreen: screen, holdQueue: true })
    try {
      control.nativeStatus('idle')
      screen.output('\x1b[H\x1b[2J' + painted)
      await new Promise<void>((resolve) => screen.flush(resolve))
      expect(screen.current.kind).toBe('panel')
      f.stop()
      expect(f.write.mock.calls).toEqual([['\x1b']])
    } finally {
      control.close()
      screen.dispose()
      vi.useRealTimers()
    }
  })

  it('leaves a picker painting without its selected row to the navigation that opened it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const f = fixture('antigravity')
    const screen = new TerminalInputScreen(antigravityInputGrammar)
    const control = new SessionCliControl(f.session, undefined, undefined, { inputScreen: screen, holdQueue: true })
    try {
      control.nativeStatus('idle')
      screen.output(
        '\x1b[H\x1b[2JRewind Conversation\r\nType to search conversations\r\n(current)\r\n[BUG]\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel',
      )
      await new Promise<void>((resolve) => screen.flush(resolve))
      expect(screen.current.kind).not.toBe('panel')
      f.stop()
      expect(f.write).not.toHaveBeenCalledWith('\x1b')
    } finally {
      control.close()
      screen.dispose()
      vi.useRealTimers()
    }
  })

  it('sends Ctrl+C as before when nothing but the prompt is on screen', () => {
    const f = fixture()
    const control = new SessionCliControl(f.session, f.mod)
    try {
      f.mod.onTurn(null)
      f.mod.onInputState?.('ready')
      f.stop()
      expect(f.write).not.toHaveBeenCalledWith('\x1b')
    } finally {
      control.close()
    }
  })
})
