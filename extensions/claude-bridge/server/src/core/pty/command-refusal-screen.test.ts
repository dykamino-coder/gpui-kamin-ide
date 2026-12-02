import { describe, expect, it, vi } from 'vitest'
import { CommandRefusalScreen } from './command-refusal-screen'

describe('command refusal screen', () => {
  it('ignores old notifications repainted in split frames, then sees a new one', async () => {
    const refused = vi.fn()
    const screen = new CommandRefusalScreen('Nothing to compact yet', refused)
    try {
      screen.output('Nothing to compact yet.\r\nagy> ')
      screen.delivered('new-command')
      screen.output('\x1b[2J\x1b[H')
      screen.output('Nothing to com')
      screen.output('pact yet.\r\nagy> ')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(refused).not.toHaveBeenCalled()
      screen.output('\r\nNothing to compact yet.\r\nagy> ')
      await expect.poll(() => refused.mock.calls).toEqual([['new-command']])
    } finally {
      screen.dispose()
    }
  })

  it('keeps the start of a long output and attributes it to the delivered command', async () => {
    const refused = vi.fn()
    const screen = new CommandRefusalScreen('Nothing to compact yet', refused)
    try {
      screen.delivered('refused-command')
      screen.output(`Nothing to compact yet.\r\n${'footer '.repeat(900)}`)
      await expect.poll(() => refused.mock.calls).toEqual([['refused-command']])
      screen.delivered('next-command')
      screen.output('\r\nCompaction completed.\r\nagy> ')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(refused.mock.calls).toEqual([['refused-command']])
    } finally {
      screen.dispose()
    }
  })
})
