// A CLI without the mod: the text it put back into its composer is erased from the
// terminal before the next one is pasted. __fixtures__/claude-returned-text.json is
// Claude Code 2.1.354's PTY output recorded in an 80x40 console: a prompt a hook
// refused, back in the composer on two, three (an attachment path) and six rows, then
// the CLI's answer to each key until the composer was empty. Ctrl+U takes one row.
import { afterEach, expect, it, vi } from 'vitest'
import recorded from './__fixtures__/claude-returned-text.json'
import { claudeInputGrammar } from './claude-input-grammar'
import { SessionCliControl } from './session-cli-control'
import { clearSessionInputState, setSessionPromptReady, submitCoordinatedText } from './session-input-coordinator'
import { TerminalInputScreen } from './terminal-input-screen'
import type { PtySession } from '../types/pty'

vi.mock('./session-io', () => ({ sendToClient: () => {} }))

type Recording = { cols: number; rows: number; text: string; events: { key?: string; out: string }[] }

const ended: (() => void)[] = []
afterEach(() => ended.splice(0).forEach((end) => end()))

async function recordedConsole(recording: Recording) {
  const screen = new TerminalInputScreen(claudeInputGrammar)
  screen.resize(recording.cols, recording.rows)
  const listeners = new Set<(data: string) => void>()
  const writes: string[] = []
  let at = 1
  const session = {
    id: 'returned-text',
    engine: 'claude',
    state: 'running',
    ws: { readyState: 0, send: () => {} },
    pty: {
      write(data: string) {
        writes.push(data)
        const event = recording.events[at]
        if (event?.key !== data) return
        at++
        // The answer comes from the PTY later.
        setTimeout(() => {
          screen.output(event.out)
          listeners.forEach((listener) => listener(event.out))
        }, 5)
      },
      onData(listener: (data: string) => void) {
        listeners.add(listener)
        return { dispose: () => listeners.delete(listener) }
      },
    },
  } as unknown as PtySession
  const control = new SessionCliControl(session, undefined, undefined, { inputScreen: screen })
  ended.push(() => {
    control.close()
    clearSessionInputState(session)
    screen.dispose()
  })
  screen.output(recording.events[0]!.out)
  await new Promise<void>((resolve) => screen.flush(resolve))
  setSessionPromptReady(session, true)
  return { session, screen, writes }
}

const standing = ({ current }: TerminalInputScreen) => (current.complete ? current.draft : current.shown)

const send = (session: PtySession, text: string) =>
  new Promise<boolean>((resolve) => submitCoordinatedText(session, text, resolve))

it.each(Object.entries(recorded as Record<string, Recording>))(
  'erases a returned text of %s before the next message is pasted',
  async (_rows, recording) => {
    const f = await recordedConsole(recording)
    expect(f.screen.current).toMatchObject({ kind: 'composer', complete: true })
    expect(f.screen.current.draft).not.toBe('')
    const paste = '\x1b[200~next message\x1b[201~'
    const drafts: (string | undefined)[] = []
    const write = f.session.pty.write.bind(f.session.pty)
    f.session.pty.write = (data) => {
      if (data === paste) drafts.push(standing(f.screen))
      write(data)
    }
    expect(await send(f.session, 'next message')).toBe(true)
    expect(drafts).toEqual([''])
    expect(standing(f.screen)).toBe('next message')
    expect(f.writes.slice(f.writes.indexOf(paste))).toEqual([paste, '\r'])
  },
)
