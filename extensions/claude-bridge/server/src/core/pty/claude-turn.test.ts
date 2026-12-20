import { beforeEach, describe, expect, it, vi } from 'vitest'

const cliInterrupt = vi.fn<() => boolean>()
const closeIdleDialog = vi.fn<() => boolean>()
const busy = vi.fn()
const returnQueue = vi.fn()
const interruptToolCalls = vi.fn()
const armSwitchConfirm = vi.fn()

vi.mock('./session-cli-control', () => ({
  sessionCliControl: (s: { cli?: boolean }) =>
    s.cli ? { interrupt: cliInterrupt, closeIdleDialog, busy, returnQueue } : undefined,
}))
vi.mock('./mcp-foreground-calls', () => ({ interruptSessionToolCalls: interruptToolCalls }))
vi.mock('./live-switch', () => ({
  armSwitchConfirm,
  isEffortLevel: (v: unknown) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(v as string),
}))
vi.mock('./effort-note', () => ({ noteEffortChanged: vi.fn() }))

const { interruptClaudeTurn, changeClaudeSettings } = await import('./claude-turn')

beforeEach(() => {
  vi.clearAllMocks()
  busy.mockReturnValue(false)
  returnQueue.mockReturnValue([])
  closeIdleDialog.mockReturnValue(false)
})

describe('interruptClaudeTurn', () => {
  it('returns an idle held message without sending control keys into the CLI', () => {
    returnQueue.mockReturnValue(['held'])
    const write = vi.fn(() => true)
    interruptClaudeTurn('s', () => ({ cli: true }) as any, write)
    expect(returnQueue).toHaveBeenCalledWith(false, expect.stringContaining('Not sent: stopped'))
    expect(write).not.toHaveBeenCalled()
    expect(cliInterrupt).not.toHaveBeenCalled()
  })
  it('uses the CLI control channel when it takes the interrupt', () => {
    busy.mockReturnValue(true)
    cliInterrupt.mockReturnValue(true)
    const session = { cli: true, streamingProxy: { interrupt: vi.fn() } } as any
    const write = vi.fn(() => true)
    interruptClaudeTurn('s', () => session, write)
    expect(write).not.toHaveBeenCalled()
    expect(session.streamingProxy.interrupt).not.toHaveBeenCalled()
    expect(interruptToolCalls).toHaveBeenCalledWith(session)
    expect(returnQueue).not.toHaveBeenCalled()
  })

  it('otherwise aborts the upstream stream and sends Ctrl+C', () => {
    const session = { streamingProxy: { interrupt: vi.fn() } } as any
    const write = vi.fn(() => true)
    interruptClaudeTurn('s', () => session, write)
    expect(session.streamingProxy.interrupt).toHaveBeenCalled()
    expect(write).toHaveBeenCalledWith('s', '\x03')
    expect(interruptToolCalls).toHaveBeenCalledWith(session)
  })

  it('closes a dialog the CLI holds between turns with Escape instead of Ctrl+C', () => {
    closeIdleDialog.mockReturnValue(true)
    const session = { cli: true, streamingProxy: { interrupt: vi.fn() } } as any
    const write = vi.fn(() => true)
    interruptClaudeTurn('s', () => session, write)
    expect(cliInterrupt).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(session.streamingProxy.interrupt).not.toHaveBeenCalled()
  })

  it('still sends Ctrl+C for an unknown session', () => {
    const write = vi.fn(() => false)
    interruptClaudeTurn('gone', () => undefined, write)
    expect(write).toHaveBeenCalledWith('gone', '\x03')
    expect(interruptToolCalls).not.toHaveBeenCalled()
  })
})

describe('changeClaudeSettings', () => {
  // `/model <name>` and `/effort <level>` typed into the CLI save the pick as
  // the user's default for new sessions; a chat's pick must stay in the chat.
  const live = () => ({ cliConversationId: 'c1', isRestarting: false, model: 'old', effort: 'high' }) as any

  it('applies a picked model by a restart with --model and types nothing into the CLI', async () => {
    const write = vi.fn(() => true)
    const session = live()
    expect(await changeClaudeSettings(session, { model: 'opus' }, write)).toEqual({
      kind: 'restart',
      model: 'opus',
      effort: 'high',
    })
    expect(write).not.toHaveBeenCalled()
    expect(session.model).toBe('old')
  })

  it('acknowledges the active effort without restarting or writing a command', async () => {
    const write = vi.fn()
    expect(await changeClaudeSettings(live(), { effort: 'high' }, write)).toEqual({ kind: 'applied' })
    expect(write).not.toHaveBeenCalled()
  })

  it('applies a picked effort by a restart with --effort and types nothing into the CLI', async () => {
    const write = vi.fn(() => true)
    expect(await changeClaudeSettings(live(), { effort: 'low' }, write)).toEqual({
      kind: 'restart',
      model: 'old',
      effort: 'low',
    })
    expect(write).not.toHaveBeenCalled()
  })

  it("keeps the user's own typed /effort as the CLI applied it", async () => {
    const write = vi.fn(() => true)
    const session = live()
    expect(await changeClaudeSettings(session, { effort: 'low', typed: true }, write)).toEqual({ kind: 'applied' })
    expect(write).not.toHaveBeenCalled()
    expect(session.effort).toBe('low')
    expect(armSwitchConfirm).toHaveBeenCalledWith(session, 'effort', 'low')
  })
})
