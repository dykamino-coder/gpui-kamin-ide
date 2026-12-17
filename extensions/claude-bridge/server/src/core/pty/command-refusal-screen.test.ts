import { describe, expect, it, vi } from 'vitest'
import { CommandRefusalScreen } from './command-refusal-screen'

// xterm parses writes asynchronously. An empty write is queued after every
// preceding frame, so its callback proves the screen has consumed that frame.
function painted(screen: CommandRefusalScreen): Promise<void> {
  const terminal = (screen as unknown as { terminal: { write(data: string, done: () => void): void } }).terminal
  return new Promise((resolve) => terminal.write('', resolve))
}

describe('command refusal screen', () => {
  it.each(['>', '›', '❯'])(
    'recognizes a refusal in the prompt line (%s) without claiming the next command',
    async (marker) => {
      const refused = vi.fn()
      const screen = new CommandRefusalScreen('Nothing to compact yet', refused, 'for shortcuts')
      try {
        screen.delivered('compact-id')
        screen.output(`${marker} Nothing to compact yet.\r\n? for shortcuts`)
        await painted(screen)
        expect(refused.mock.calls).toEqual([['compact-id']])
        screen.delivered('next-id')
        screen.output(`\x1b[2J\x1b[H${marker} Nothing to compact yet.\r\n? for shortcuts`)
        await painted(screen)
        expect(refused.mock.calls).toEqual([['compact-id']])
      } finally {
        screen.dispose()
      }
    },
  )
  it('recognizes a fresh toast at the same screen position after disappearance', async () => {
    const refused = vi.fn()
    const screen = new CommandRefusalScreen('Nothing to compact yet', refused, 'agy> ')
    try {
      screen.output('Nothing to compact yet.\r\nagy> ')
      screen.delivered('new')
      screen.output('\x1b[2J\x1b[Hagy> ')
      await painted(screen)
      screen.output('\x1b[2J\x1b[HNothing to compact yet.\r\nagy> ')
      await painted(screen)
      expect(refused.mock.calls).toEqual([['new']])
    } finally {
      screen.dispose()
    }
  })

  it('matches wrapped notifications but ignores quoted prose', async () => {
    const refused = vi.fn()
    const screen = new CommandRefusalScreen('Nothing to compact yet', refused, 'agy> ')
    try {
      screen.resize(10, 80)
      screen.delivered('new')
      screen.output('The CLI said "Nothing to compact yet" in an earlier turn.\r\n')
      await painted(screen)
      expect(refused).not.toHaveBeenCalled()
      screen.output('Nothing to compact yet.\r\n')
      await painted(screen)
      expect(refused.mock.calls).toEqual([['new']])
    } finally {
      screen.dispose()
    }
  })
  it('ignores old notifications repainted in split frames, then sees a new one', async () => {
    const refused = vi.fn()
    const screen = new CommandRefusalScreen('Nothing to compact yet', refused, 'agy> ')
    try {
      screen.output('Nothing to compact yet.\r\nagy> ')
      screen.delivered('new-command')
      screen.output('\x1b[2J\x1b[H')
      await painted(screen)
      screen.output('Nothing to com')
      await painted(screen)
      screen.output('pact yet.\r\nagy> ')
      await painted(screen)
      expect(refused).not.toHaveBeenCalled()
      screen.output('\r\nNothing to compact yet.\r\nagy> ')
      await painted(screen)
      expect(refused.mock.calls).toEqual([['new-command']])
    } finally {
      screen.dispose()
    }
  })

  it('keeps the start of a long output and attributes it to the delivered command', async () => {
    const refused = vi.fn()
    const screen = new CommandRefusalScreen('Nothing to compact yet', refused, 'agy> ')
    try {
      screen.delivered('refused-command')
      screen.output(`Nothing to compact yet.\r\n${'footer '.repeat(900)}`)
      await painted(screen)
      expect(refused.mock.calls).toEqual([['refused-command']])
      screen.delivered('next-command')
      screen.output('\r\nCompaction completed.\r\nagy> ')
      await painted(screen)
      expect(refused.mock.calls).toEqual([['refused-command']])
    } finally {
      screen.dispose()
    }
  })
})
