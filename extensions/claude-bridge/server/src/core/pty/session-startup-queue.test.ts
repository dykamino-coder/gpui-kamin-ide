import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { antigravityInputGrammar } from './antigravity-permission-mode'
import { SessionCliControl } from './session-cli-control'
import { getSessionInputSnapshot } from './session-input-coordinator'
import { TerminalInputScreen } from './terminal-input-screen'

vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<typeof import('./antigravity-catalog')>()),
  lastAntigravityModels: () => [{ id: 'model-low', name: 'model (Low)' }],
}))

it('accepts the first chat message during startup without typing into the busy terminal', async () => {
  const frames: { type: string; isWorking?: boolean; promptReady?: boolean }[] = []
  let echo: (() => void) | undefined
  const write = vi.fn((data: string) => {
    if (data.includes('hello')) echo?.()
  })
  const session = {
    id: 'startup-queue',
    engine: 'antigravity',
    state: 'running',
    pty: {
      write,
      onData: (callback: () => void) => {
        echo = callback
        return {
          dispose: () => {
            echo = undefined
          },
        }
      },
    },
    ws: { readyState: 1, bufferedAmount: 0, send: (s: string) => frames.push(JSON.parse(s)) },
  } as unknown as PtySession
  const screen = new TerminalInputScreen(antigravityInputGrammar)
  const control = new SessionCliControl(session, undefined, undefined, {
    holdQueue: true,
    inputScreen: screen,
    promptWait: () => (screen.current.kind === 'composer' ? undefined : 'starting'),
  })
  const activity = () => frames.findLast((frame) => frame.type === 'session:activity')
  const paint = async (body: string) => {
    screen.output('\x1b[H\x1b[2J' + body)
    await new Promise<void>((resolve) => screen.flush(resolve))
  }
  try {
    control.nativeStatus('idle')
    await paint('history\r\n────────\r\n> \r\n────────\r\nesc to cancel auto · model · low')
    expect(screen.current.kind).toBe('busy')
    expect(getSessionInputSnapshot(session).promptReady).toBe(false)
    expect(activity()).toMatchObject({ isWorking: false, promptReady: true })
    control.nativeStatus('working')
    expect(activity()).toMatchObject({ isWorking: true, promptReady: false })
    control.nativeStatus('idle')
    await paint('> first question\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel')
    expect(screen.current.kind).toBe('panel')
    expect(activity()?.promptReady).toBe(false)
    await paint('history\r\n────────\r\n> \r\n────────\r\nesc to cancel auto · model · low')
    expect(screen.current.kind).toBe('busy')
    expect(control.submit('hello', 'startup-message')).toBe(true)
    control.snapshot()
    expect(activity()?.promptReady).toBe(false)
    expect(write).not.toHaveBeenCalled()
    await paint('history\r\n────────\r\n> \r\n────────\r\n? for shortcuts model · low')
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('\x1b[200~hello\x1b[201~'))
    // A status repaint reaches the PTY first. The delayed draft, not this
    // unrelated update, is the earliest frame on which Enter can be sent.
    await paint('updated\r\n────────\r\n> \r\n────────\r\n? for shortcuts model · low')
    echo?.()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(write).not.toHaveBeenCalledWith('\r')
    await paint('updated\r\n────────\r\n> hello\r\n────────\r\n? for shortcuts model · low')
    echo?.()
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('\r'))
    expect(write.mock.calls.filter(([data]) => data.includes('hello'))).toHaveLength(1)
  } finally {
    control.close()
    screen.dispose()
  }
})
