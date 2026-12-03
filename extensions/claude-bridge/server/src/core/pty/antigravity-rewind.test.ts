import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import currentCapture from './fixtures/antigravity-rewind-current.json'
import { AntigravityRewind, type RewindOutcome } from './antigravity-rewind'
import type { PtySession } from './types'
import {
  awaitTerminalCommandHistory,
  cancelTerminalCommand,
  driverSettles,
  hasPendingTerminalCommand,
  replayTerminalCommandReceipts,
  settleTerminalCommand,
  trackTerminalCommand,
} from './terminal-command-receipts'

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('./session-io', () => ({
  sendToClient: (_ws: unknown, message: Record<string, unknown>) => (sent.push(message), true),
}))
const old = 'ccc16cda-e1a6-43d7-b5b2-1fc161522b24'
const next = 'cb898622-6ba0-4ecc-93f1-58fc13def060'
const foreign = '30af9b66-c0a6-40a8-95d3-85658961ef92'
const paint = (body: string) => `\x1b[H\x1b[2J${body.replaceAll('\n', '\r\n')}`
// Native small-terminal capture pages one item, including an unmarked first
// item. The current item has its own > marker; neither is inferred from keys.
const picker = (index: number) =>
  paint(
    `Rewind Conversation\n\n${index === 3 ? '> (current)' : '  Reply exactly ONE.'}\n    (2m ago)\n  [${index}-${index} of 3 items]\n\nKeyboard: ↑↓ Navigate  enter Select  esc Cancel`,
  )
const composer = paint(
  'Previous reply\n────────────────────\n> \n────────────────────\n? for shortcuts                     Auto · model',
)
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 15))

describe('owned native rewind lifecycle', () => {
  it('settles the native current capture after a full composer redraw', async () => {
    const finish = vi.fn()
    const rewind = new AntigravityRewind(vi.fn(), finish)
    rewind.resize(80, 24)
    rewind.delivered('capture', old)
    await tick()
    for (const data of currentCapture.slice(0, -1)) {
      rewind.output(data)
      await tick()
    }
    expect(rewind.input('\r')).toBe(true)
    rewind.output(currentCapture.at(-1)!)
    await tick()
    expect(finish).toHaveBeenCalledExactlyOnceWith('capture', 'unchanged', old, old)
    rewind.dispose()
  })
  it('orders native resizes with pending redraws before accepting the selected row', async () => {
    const finish = vi.fn()
    const rewind = new AntigravityRewind(vi.fn(), finish)
    rewind.resize(80, 24)
    rewind.delivered('resized', old)
    await tick()
    const full = paint(
      'Previous answer\n\n────────────────────\n>\n────────────────────\nRewind Conversation\n\n  First\n    (2m ago)\n\n  Second\n    (1m ago)\n\n> (current)\n\nKeyboard: ↑↓ Navigate enter Select esc Cancel',
    )
    rewind.output('\x1b[?1049h' + full)
    rewind.resize(80, 1)
    rewind.output('\x1b[H\n\x1b[J\x1b[1;60H\x1b[1K Model')
    rewind.resize(80, 24)
    rewind.output(full)
    await tick()
    expect(rewind.input('\r')).toBe(true)
    rewind.output('\x1b[?1049l' + composer)
    await tick()
    expect(finish).toHaveBeenCalledExactlyOnceWith('resized', 'unchanged', old, old)
    rewind.dispose()
  })
  it.each([
    { name: 'current', index: 3, outcome: 'unchanged', reload: false },
    { name: 'other turn', index: 2, outcome: 'applied', reload: false },
    { name: 'beginning', index: 1, outcome: 'new-conversation', reload: false },
    { name: 'cancel', index: 2, outcome: 'unchanged', reload: false },
    { name: 'foreign picker', index: 2, outcome: 'unchanged', reload: false },
    { name: 'consecutive rewinds', index: 3, outcome: 'unchanged', reload: false },
    ...(['unchanged', 'applied', 'new-conversation'] as const).map((outcome) => ({
      name: `reload during ${outcome}`,
      index: outcome === 'unchanged' ? 3 : outcome === 'applied' ? 2 : 1,
      outcome,
      reload: true,
    })),
  ])('$name: one final receipt, replay and next delivery', async ({ name, index, outcome, reload }) => {
    sent.length = 0
    const session = { id: 'rewind-session', engine: 'antigravity', ws: null } as unknown as PtySession
    const finals: RewindOutcome[] = []
    const rewind = new AntigravityRewind(
      (id, from) => awaitTerminalCommandHistory(session, 'rewind', from, id),
      (id, result, from) => {
        finals.push(result)
        if (result === 'unchanged') cancelTerminalCommand(session, 'rewind', id)
        else settleTerminalCommand(session, 'rewind', from, Date.now(), id)
      },
    )
    driverSettles(session, (command) => {
      if (command.source === 'rewind') rewind.delivered(command.id, old)
    })
    try {
      for (let n = 0; n < (name === 'consecutive rewinds' ? 2 : 1); n++) {
        if (name === 'foreign picker') {
          rewind.output(picker(index))
          await tick()
        }
        trackTerminalCommand(session, `request-${n}`, '/rewind', n)
        await tick()
        if (name !== 'foreign picker') {
          // Enter/footer without an opened, selected picker cannot settle it.
          expect(rewind.input('\r')).toBe(false)
          rewind.output(composer)
          await tick()
          expect(finals).toHaveLength(n)
          rewind.output(picker(index))
          await tick()
          if (reload) {
            replayTerminalCommandReceipts(session)
            expect(sent).toHaveLength(0)
          }
          rewind.input(name === 'cancel' ? '\x1b' : '\r')
          rewind.confirm({ from: foreign, to: next })
          rewind.output(paint('Auto · model')) // footer alone is insufficient
          await tick()
          expect(finals).toHaveLength(n)
          // Split native redraw: disappearance alone cannot complete it.
          rewind.output(composer.slice(0, 24))
          await tick()
          expect(finals).toHaveLength(n)
          rewind.output(composer.slice(24))
          await tick()
          if (outcome !== 'unchanged') {
            expect(finals).toHaveLength(n)
            // The next turn is allowed to create the new root UUID.
            expect(hasPendingTerminalCommand(session)).toBe(false)
            rewind.confirm({ from: old, to: outcome === 'applied' ? old : next })
          }
        }
        expect(finals).toEqual(Array.from({ length: n + 1 }, () => outcome))
        expect(sent.filter((message) => !message.snapshot)).toHaveLength(n + 1)
        expect(hasPendingTerminalCommand(session)).toBe(false)
        rewind.output(composer)
        rewind.historyChanged(old)
        rewind.confirm({ from: old, to: next })
        await tick()
        expect(finals).toHaveLength(n + 1)
      }
      const before = sent.length
      replayTerminalCommandReceipts(session)
      expect(sent.slice(before)).toEqual(sent.slice(0, before).map((message) => ({ ...message, snapshot: true })))
      // A subsequent observed command owns its own receipt rather than being
      // held by, or receiving an acknowledgement from, the previous rewind.
      trackTerminalCommand(session, 'next-send', '/compact', 10)
      settleTerminalCommand(session, 'compact', old)
      expect(hasPendingTerminalCommand(session)).toBe(false)
      expect(sent.at(-1)).toMatchObject({ id: 'next-send', committed: true })
    } finally {
      rewind.dispose()
    }
  })

  it.each(['  [1-3 of 3 items]', ''])('uses the selected marker on a complete list (%s)', async (page) => {
    const finish = vi.fn()
    const rewind = new AntigravityRewind(vi.fn(), finish)
    rewind.delivered('one', old)
    await tick()
    rewind.output(
      paint(
        `Rewind Conversation\n\n  First\n    (2m ago)\n> Second\n    (1m ago)\n  (current)\n${page}\n\nKeyboard: ↑↓ Navigate enter Select esc Cancel`,
      ),
    )
    await tick()
    rewind.input('\r')
    rewind.output(composer)
    await tick()
    rewind.confirm({ from: old, to: next })
    expect(finish).not.toHaveBeenCalled()
    rewind.historyChanged(old)
    expect(finish).toHaveBeenCalledExactlyOnceWith('one', 'applied', old, old)
    rewind.dispose()
  })

  it('retains the owned picker when native scrolling removes its heading', async () => {
    const finish = vi.fn()
    const rewind = new AntigravityRewind(vi.fn(), finish)
    rewind.resize(104, 35)
    rewind.delivered('scrolled', old)
    await tick()
    rewind.output(picker(1))
    await tick()
    rewind.output('\r\x1b[35d\x1b[13S')
    await tick()
    rewind.output('\r\x1bM\x1b[94m> (current)\x1b[m\x1b[K\r\n  [3-3 of 3 items]\x1b[K')
    await tick()
    expect(rewind.input('\r')).toBe(true)
    rewind.output(composer)
    await tick()
    expect(finish).toHaveBeenCalledExactlyOnceWith('scrolled', 'unchanged', old, old)
    rewind.dispose()
  })
})
