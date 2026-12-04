import { describe, expect, it, vi } from 'vitest'
import { CommandRefusalScreen } from './command-refusal-screen'

describe('command refusal screen', () => {
  it.each(['>', '›', '❯'])(
    'recognizes a refusal in the prompt line (%s) without claiming the next command',
    async (marker) => {
      const refused = vi.fn()
      const screen = new CommandRefusalScreen('Nothing to compact yet', refused, 'for shortcuts')
      try {
        screen.delivered('compact-id')
        screen.output(`${marker} Nothing to compact yet.\r\n? for shortcuts`)
        await expect.poll(() => refused.mock.calls, { timeout: 300 }).toEqual([['compact-id']])
        screen.delivered('next-id')
        screen.output(`\x1b[2J\x1b[H${marker} Nothing to compact yet.\r\n? for shortcuts`)
        await new Promise((resolve) => setTimeout(resolve, 30))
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
      await new Promise((resolve) => setTimeout(resolve, 30))
      screen.output('\x1b[2J\x1b[HNothing to compact yet.\r\nagy> ')
      await expect.poll(() => refused.mock.calls).toEqual([['new']])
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
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(refused).not.toHaveBeenCalled()
      screen.output('Nothing to compact yet.\r\n')
      await expect.poll(() => refused.mock.calls).toEqual([['new']])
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
      await new Promise((resolve) => setTimeout(resolve, 30))
      screen.output('Nothing to com')
      await new Promise((resolve) => setTimeout(resolve, 30))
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
    const screen = new CommandRefusalScreen('Nothing to compact yet', refused, 'agy> ')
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
