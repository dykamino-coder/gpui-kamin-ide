// A Claude chat's mode changes in the running CLI. The screens are those of the
// pinned Claude Code 2.1.336 (isolated-home PTY probe, 16.12): the editor between
// two rules and, below it, the mode its Shift+Tab cycle reached. The fake CLI
// steps that same cycle on each Shift+Tab.
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ idle: true, retained: [] as string[], sent: [] as any[], noted: vi.fn() }))
vi.mock('./permission-modes', async (original) => ({
  ...(await original<typeof import('./permission-modes')>()),
  modeChangeIdle: () => h.idle,
}))
vi.mock('./permission-selections', async (original) => ({
  ...(await original<typeof import('./permission-selections')>()),
  retainModeSelection: (_token: string, _id: string, mode: string) => h.retained.push(mode),
}))
vi.mock('./session-io', () => ({ sendToClient: (_ws: unknown, message: unknown) => h.sent.push(message) }))
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: h.noted }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))

import type { PtySession } from '../types/pty'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { attachClaudeModeControl, changeClaudeModeInPlace, claudeScreenMode } from './claude-mode-switch'
import { noteLaunchedClaudeMode } from './claude-permissions'
import { approvedMode } from './plan-approval'
import { buildClaudeArgs } from './session-env'
import { nativePermissionModes } from './native-permission-modes'
import { changePermissionMode } from './permission-mode-change'
import { signalPrompt } from './prompt-wait'
import { deliveryGates } from './submission-expansion'
import { infoLog } from '../logging'

const RULE = '─'.repeat(100)
const FOOTERS: Record<string, string> = {
  default: '  ⏸ manual mode on · ? for shortcuts · ← for agents',
  acceptEdits: '  ⏵⏵ accept edits on (shift+tab to cycle) · ← for agents',
  plan: '  ⏸ plan mode on (shift+tab to cycle) · ← for agents',
  bypassPermissions: '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents',
  auto: '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents',
  dontAsk: "  ⏵⏵ don't ask on (shift+tab to cycle) · ← for agents",
}
const screenOf = (mode: string) => ['', ' ▐▛███▜▌   Claude Code v2.1.336', '', RULE, '❯ ', RULE, FOOTERS[mode]!]

/** The CLI's Shift+Tab steps through `cycle`; it repaints only its footer row,
 *  and leaves it out of a console of less than 17 rows. */
function fakeCli(cycle: readonly string[], start = cycle[0]!, rows = 30) {
  const screen = new TerminalInputScreen(claudeInputGrammar)
  screen.resize(100, rows)
  let mode = start
  const keys: string[] = []
  const pty = {
    write(data: string) {
      keys.push(data)
      if (data !== '\x1b[Z') return
      mode = mode === 'dontAsk' ? 'default' : cycle[(cycle.indexOf(mode) + 1) % cycle.length]!
      setTimeout(() => screen.output(`\x1b[7;1H\x1b[2K${footer()}`), 1)
    },
    cols: 100,
    rows,
    resize(cols: number, height: number) {
      Object.assign(pty, { cols, rows: height })
      sizes.push(height)
      setTimeout(() => {
        screen.resize(cols, height)
        paint()
      }, 1)
    },
    onExit: () => ({ dispose: () => undefined }),
  }
  const sizes: number[] = []
  const footer = () => (pty.rows < 17 ? '' : FOOTERS[mode]!)
  const paint = () => screen.output('\x1b[2J\x1b[H' + [...screenOf(mode).slice(0, -1), footer()].join('\r\n'))
  paint()
  return { screen, pty, keys, sizes, mode: () => mode }
}

async function chat(args: string[], cycle: readonly string[], start?: string, rows?: number) {
  const session = { id: 's', engine: 'claude', tokenId: 't', cliConversationId: 'conv-1', launchConfig: {} } as any
  noteLaunchedClaudeMode(session as PtySession, args)
  const cli = fakeCli(cycle, start, rows)
  attachClaudeModeControl(session, cli.screen, cli.pty)
  await new Promise<void>((resolve) => cli.screen.flush(resolve))
  return { session: session as PtySession, cli }
}

const WITH_BYPASS = ['bypassPermissions', 'auto', 'default', 'acceptEdits', 'plan']
const WITHOUT_BYPASS = ['default', 'acceptEdits', 'plan', 'auto']

afterEach(() => {
  h.idle = true
  h.retained.length = 0
  h.sent.length = 0
})

describe('Claude permission mode in the running CLI', () => {
  it('reads the mode only from the service area below the editor', () => {
    for (const [mode, footer] of Object.entries(FOOTERS))
      expect(claudeScreenMode([RULE, '❯ ', RULE, footer])).toBe(mode)
    // Conversation text quoting a footer is not the CLI's mode.
    expect(claudeScreenMode([FOOTERS.plan!, RULE, '❯ ', RULE, '  ? for shortcuts'])).toBeUndefined()
    expect(claudeScreenMode([FOOTERS.plan!])).toBeUndefined()
  })

  it.each([
    ['bypassPermissions', 'plan', 4],
    ['plan', 'bypassPermissions', 1],
    ['bypassPermissions', 'default', 2],
    ['acceptEdits', 'bypassPermissions', 2],
  ])(
    'switches %s to %s in place with the cycle steps, keeping the pick for later launches',
    async (from, to, presses) => {
      const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS, from)
      expect(await changeClaudeModeInPlace(session, to as any)).toBe(true)
      expect(cli.mode()).toBe(to)
      expect(cli.keys).toEqual(Array(presses).fill('\x1b[Z'))
      expect(session.launchConfig).toMatchObject({ claudePermissionMode: to })
      expect(h.retained).toEqual([to])
      expect(h.sent.at(-1)).toMatchObject({ type: 'session:claude-permissions', selected: to })
    },
  )

  it('switches in a console too low to show the mode, and gives it its height back', async () => {
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS, 'bypassPermissions', 11)
    expect(await changeClaudeModeInPlace(session, 'default')).toBe(true)
    expect(cli.mode()).toBe('default')
    expect(cli.keys).toEqual(Array(2).fill('\x1b[Z'))
    expect(cli.sizes).toEqual([24, 11])
  })

  it('steps from the mode the CLI has now, not from what a low console showed before', async () => {
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS, 'default')
    cli.pty.resize(100, 11)
    await new Promise((resolve) => setTimeout(resolve, 5))
    cli.pty.write('\x1b[Z') // the person, in the Console: the mode is Accept edits now
    cli.keys.length = 0
    expect(await changeClaudeModeInPlace(session, 'acceptEdits')).toBe(true)
    expect(cli.mode()).toBe('acceptEdits')
    expect(cli.keys).toEqual([])
  })

  it('an approved plan entered in place returns to the mode the person left, not a step on the way', async () => {
    const { session } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS)
    expect(await changeClaudeModeInPlace(session, 'plan')).toBe(true)
    expect(approvedMode(session, { action: 'accept' } as any, () => true, 'default')).toBe('bypassPermissions')
    expect(session.launchConfig?.claudeBypassBeforePlan).toBe(true)
  })

  it.each([
    ['bypassPermissions', ['--permission-mode', 'default'], WITHOUT_BYPASS],
    ['dontAsk', ['--dangerously-skip-permissions'], WITH_BYPASS],
  ])('leaves %s to a restart when the running cycle can not reach it, pressing nothing', async (to, args, cycle) => {
    const { session, cli } = await chat(args, cycle)
    expect(await changeClaudeModeInPlace(session, to as any)).toBe(false)
    expect(cli.keys).toEqual([])
    expect(session.launchConfig).toEqual({})
    expect(infoLog).toHaveBeenCalledWith(
      'Permission mode requires CLI restart',
      expect.objectContaining({ session: session.id, target: to, reason: 'mode is outside the running cycle' }),
    )
  })

  // Live 1.0.182 (SLEEP-MODE-182): a chat with a saved mode was launched without
  // Bypass in its cycle, so picking Bypass restarted the CLI through a
  // hibernate and wake. Every saved-mode launch now keeps Bypass available
  // while the saved mode stays the active one.
  it.each(['default', 'acceptEdits', 'plan', 'dontAsk'] as const)(
    'a chat launched with its saved %s mode enters Bypass in place, with no restart',
    async (saved) => {
      const args = buildClaudeArgs({ claudePermissionMode: saved })
      expect(args[args.indexOf('--permission-mode') + 1]).toBe(saved)
      expect(args).not.toContain('--dangerously-skip-permissions')
      const { session, cli } = await chat(args, WITH_BYPASS, saved)
      const restart = vi.fn(async () => undefined)
      const outcome = await nativePermissionModes.change(session, 'bypassPermissions', {
        isCurrent: () => true,
        restart,
      })
      expect(outcome.kind).toBe('applied')
      expect(restart).not.toHaveBeenCalled()
      expect(cli.mode()).toBe('bypassPermissions')
    },
  )

  it('leaves Don’t Ask in place for a mode of the cycle', async () => {
    const { session, cli } = await chat(['--permission-mode', 'dontAsk'], WITHOUT_BYPASS, 'dontAsk')
    expect(await changeClaudeModeInPlace(session, 'acceptEdits')).toBe(true)
    expect(cli.keys).toHaveLength(2)
  })

  it('answers a second pick during a change itself, never by a restart under it', async () => {
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS)
    const first = changeClaudeModeInPlace(session, 'plan')
    expect(await changeClaudeModeInPlace(session, 'dontAsk')).toBe(true)
    expect(await first).toBe(true)
    expect(cli.mode()).toBe('plan')
    expect(cli.keys).toHaveLength(4)
  })

  it('presses nothing while the chat is not idle at its prompt', async () => {
    h.idle = false
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS)
    expect(await changeClaudeModeInPlace(session, 'plan')).toBe(false)
    expect(cli.keys).toEqual([])
  })

  it('follows a mode the person picked in the console', async () => {
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS)
    cli.pty.write('\x1b[Z')
    await vi.waitFor(() => expect(h.sent.at(-1)).toMatchObject({ selected: 'auto' }))
    expect(session.launchConfig).toEqual({})
  })

  // Live on 6.3.274: Manual picked, /clear typed at once. The chat stayed
  // "Bypass · Manual pending" and its next message ran a command unasked.
  it('offers a refused pick again once the chat is idle, a few times at most', async () => {
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS)
    Object.assign(session, {
      state: 'running',
      lastActivityAt: new Date(0),
      childSessions: [],
      pendingElicitations: new Map(),
    })
    const host = { isCurrent: () => true, restart: vi.fn(async () => undefined) }
    h.idle = false
    await changePermissionMode(session, 'default', host)
    expect(h.sent.at(-1)).toMatchObject({ selected: 'bypassPermissions', reason: expect.any(String) })
    const refusals = h.sent.length
    signalPrompt(session) // a prompt with something still on its way
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(h.sent).toHaveLength(refusals)
    h.idle = true
    signalPrompt(session)
    await vi.waitFor(() => expect(h.sent).toHaveLength(refusals + 1))
    expect(h.sent.at(-1).reason).toBeUndefined()
    // The chat sends its pick again, and it is applied in place.
    await changePermissionMode(session, 'default', host)
    expect(cli.mode()).toBe('default')
    expect(host.restart).not.toHaveBeenCalled()

    const offers = async () => {
      h.sent.length = 0
      for (let i = 0; i < 6; i++) {
        await changePermissionMode(session, 'dontAsk', host)
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      return h.sent.filter((m) => !m.reason).length
    }
    expect(await offers()).toBe(3)
  })

  // Live on 6.3.274: 8 of 11 picks waited the whole 8 s. The console opens at 40
  // rows and shrinks to the panel; the editor was still looked for at its old rows.
  it('sees the mode in a console that shrank after the start', async () => {
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS)
    const gap = Array(30).fill('')
    cli.screen.resize(100, 40)
    cli.screen.output('\x1b[2J\x1b[H' + [...gap, ...screenOf('bypassPermissions')].join('\r\n'))
    await new Promise<void>((resolve) => cli.screen.flush(resolve))
    cli.screen.resize(100, 17)
    cli.screen.output('\x1b[2J\x1b[H' + screenOf('bypassPermissions').join('\r\n'))
    await new Promise<void>((resolve) => cli.screen.flush(resolve))
    expect(await changeClaudeModeInPlace(session, 'default')).toBe(true)
    expect(cli.keys).toHaveLength(2)
  })

  it('notes a pick the CLI never showed', async () => {
    const { session } = await chat(['--dangerously-skip-permissions'], ['bypassPermissions', 'auto'])
    expect(await changeClaudeModeInPlace(session, 'default')).toBe(false)
    const facts = { modeFrom: 'bypassPermissions', modeSeen: 'bypassPermissions', modeTarget: 'default' }
    expect(h.noted).toHaveBeenCalledWith('mode_not_confirmed', expect.objectContaining({ sessionId: 's', ...facts }))
  })

  it('holds a message sent during the change until the picked mode runs', async () => {
    const { session, cli } = await chat(['--dangerously-skip-permissions'], WITH_BYPASS)
    const change = changeClaudeModeInPlace(session, 'plan')
    const gate = deliveryGates.get(session)
    expect(gate).toBeDefined()
    await gate
    expect(cli.mode()).toBe('plan')
    expect(deliveryGates.has(session)).toBe(false)
    expect(await change).toBe(true)
  })
})
