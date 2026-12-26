// A Claude chat's mode changes in place against the screen the real CLI draws.
// __fixtures__/claude-mode-cycle.json is Claude Code 2.1.336's PTY output recorded
// live through Bridge in a 62x12 console: its startup, then its answer to each
// Shift+Tab. Replayed in order through the server's own screen model, the way
// claude-input-control.ts feeds it (the screen takes the PTY's size before each chunk).
// In that width Manual shows only "⏸ manual mode on · ← for agents" — no "? for
// shortcuts" — and the CLI repaints only the changed cells of the mode line.
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ idle: true, retained: [] as string[], sent: [] as any[] }))
vi.mock('./permission-modes', async (original) => ({
  ...(await original<typeof import('./permission-modes')>()),
  modeChangeIdle: () => h.idle,
}))
vi.mock('./permission-selections', async (original) => ({
  ...(await original<typeof import('./permission-selections')>()),
  retainModeSelection: (_token: string, _id: string, mode: string) => h.retained.push(mode),
}))
vi.mock('./session-io', () => ({ sendToClient: (_ws: unknown, message: unknown) => h.sent.push(message) }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))

import type { PtySession } from '../types/pty'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { attachClaudeModeControl, changeClaudeModeInPlace } from './claude-mode-switch'
import { noteLaunchedClaudeMode } from './claude-permissions'
import { warnLog } from '../logging'
import recorded from './__fixtures__/claude-mode-cycle.json'
import hookDialog from './__fixtures__/claude-hook-dialog.json'

type Recording = { cols: number; rows: number; events: { out?: string; resize?: number[]; key?: string }[] }

/** The recorded CLI: every Shift+Tab gets the answer the real one drew. */
function recordedCli(recording: Recording) {
  const screen = new TerminalInputScreen(claudeInputGrammar)
  let size = [recording.cols, recording.rows]
  let at = 0
  const keys: string[] = []
  const play = () => {
    for (; at < recording.events.length && !recording.events[at]!.key; at++) {
      const event = recording.events[at]!
      if (event.resize) size = event.resize
      if (event.out === undefined) continue
      screen.resize(size[0]!, size[1]!)
      screen.output(event.out)
    }
  }
  const pty = {
    write(data: string) {
      keys.push(data)
      if (data !== '\x1b[Z') throw new Error(`The recorded CLI got ${JSON.stringify(data)}`)
      if (!recording.events[at]?.key) throw new Error('The recording has no answer to this Shift+Tab')
      at++
      // The answer comes from the PTY later, as its own chunks.
      setTimeout(play, 1)
    },
    cols: 100,
    rows: 40,
    resize: () => undefined,
    onExit: () => ({ dispose: () => undefined }),
  }
  play()
  const settled = () => new Promise<void>((resolve) => setTimeout(() => screen.flush(resolve), 5))
  return { screen, pty, keys, settled }
}

async function chat(recording: Recording, args: string[]) {
  const session = { id: 's', engine: 'claude', tokenId: 't', cliConversationId: 'conv-1', launchConfig: {} } as any
  noteLaunchedClaudeMode(session as PtySession, args)
  const cli = recordedCli(recording)
  attachClaudeModeControl(session, cli.screen, cli.pty)
  await cli.settled()
  return { session: session as PtySession, cli }
}

const BYPASS = { recording: recorded.bypassLaunch as Recording, args: ['--dangerously-skip-permissions'] }
const ACCEPT_EDITS = { recording: recorded.acceptEditsLaunch as Recording, args: ['--permission-mode', 'acceptEdits'] }

afterEach(() => {
  h.idle = true
  h.retained.length = 0
  h.sent.length = 0
  vi.mocked(warnLog).mockClear()
})

describe('Claude permission mode in place, against the recorded CLI', () => {
  // Bypass launch cycle, as recorded: bypass → auto → manual → accept edits → plan → bypass.
  it.each([
    ['bypassPermissions', 0],
    ['default', 2],
    ['acceptEdits', 3],
    ['plan', 4],
  ])('a bypass-launched chat reaches %s in place with %i Shift+Tab', async (to, presses) => {
    const { session, cli } = await chat(BYPASS.recording, BYPASS.args)
    expect(await changeClaudeModeInPlace(session, to as any)).toBe(true)
    expect(cli.keys).toEqual(Array(presses).fill('\x1b[Z'))
    expect(session.launchConfig).toMatchObject({ claudePermissionMode: to })
    expect(h.sent.at(-1)).toMatchObject({ type: 'session:claude-permissions', selected: to })
    // Confirmed by the CLI's own answer: no fallback was logged.
    expect(warnLog).not.toHaveBeenCalled()
  })

  it('reads the mode of a launch whose mode line has no hint beside it', async () => {
    const { session, cli } = await chat(ACCEPT_EDITS.recording, ACCEPT_EDITS.args)
    expect(h.sent.at(-1)).toMatchObject({ selected: 'acceptEdits' })
    // Three Shift+Tabs in the console: plan, auto, then a bare "⏸ manual mode on".
    for (let i = 0; i < 3; i++) {
      cli.pty.write('\x1b[Z')
      await cli.settled()
    }
    expect(h.sent.at(-1)).toMatchObject({ selected: 'default' })
    cli.keys.length = 0
    expect(await changeClaudeModeInPlace(session, 'acceptEdits')).toBe(true)
    expect(cli.keys).toEqual(['\x1b[Z'])
  })

  it('an acceptEdits launch reaches plan in place and leaves bypass to a restart', async () => {
    const first = await chat(ACCEPT_EDITS.recording, ACCEPT_EDITS.args)
    expect(await changeClaudeModeInPlace(first.session, 'plan')).toBe(true)
    expect(first.cli.keys).toEqual(['\x1b[Z'])
    const second = await chat(ACCEPT_EDITS.recording, ACCEPT_EDITS.args)
    expect(await changeClaudeModeInPlace(second.session, 'bypassPermissions')).toBe(false)
    expect(second.cli.keys).toEqual([])
  })

  it('presses nothing for Don’t Ask or while the chat is busy or in a dialog', async () => {
    const { session, cli } = await chat(BYPASS.recording, BYPASS.args)
    expect(await changeClaudeModeInPlace(session, 'dontAsk')).toBe(false)
    h.idle = false
    expect(await changeClaudeModeInPlace(session, 'plan')).toBe(false)
    expect(cli.keys).toEqual([])
  })

  // A hook that answers "ask" makes the CLI draw its permission dialog over the
  // editor. Taking it away, the CLI does not write the row that is blank in both
  // (between the editor and the mode line). The server waited for that row for
  // good: 8 s later the pick ended in a restart and a sent message came back.
  // The recording is anonymised: visible paths, the session id and the plan name
  // are replaced by text of the same length, and each base64 msg= of the CLI's
  // OSC 7501 status by one neutral text. The mode does not depend on them.
  it('changes the mode after a permission dialog covered the editor', async () => {
    const { session, cli } = await chat(hookDialog as Recording, BYPASS.args)
    expect(cli.screen.current).toMatchObject({ kind: 'composer', complete: true })
    expect(await changeClaudeModeInPlace(session, 'acceptEdits')).toBe(true)
    expect(cli.keys).toEqual(Array(3).fill('\x1b[Z'))
    expect(h.sent.at(-1)).toMatchObject({ type: 'session:claude-permissions', selected: 'acceptEdits' })
    expect(warnLog).not.toHaveBeenCalled()
  }, 12_000)
})
