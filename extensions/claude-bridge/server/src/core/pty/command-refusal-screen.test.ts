import { describe, expect, it, vi } from 'vitest'
import { CommandRefusalScreen } from './command-refusal-screen'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'

/** The detector reads the session's screen model; output reaches it through that model. */
function refusalOn(text: string, frameEnd: string) {
  const input = new TerminalInputScreen(claudeInputGrammar)
  const refused = vi.fn()
  const screen = new CommandRefusalScreen(input, text, refused, frameEnd)
  return {
    input,
    refused,
    screen,
    output: (data: string) => input.output(data),
    delivered: (id: string) => {
      const command = { id } as { id: string; onEnd?: () => void }
      screen.delivered(command)
      return command
    },
    dispose: () => {
      screen.dispose()
      input.dispose()
    },
  }
}
const painted = (input: TerminalInputScreen) => new Promise<void>((resolve) => input.flush(resolve))

describe('command refusal screen', () => {
  it.each(['>', '›', '❯'])(
    'recognizes a refusal in the prompt line (%s) without claiming the next command',
    async (marker) => {
      const t = refusalOn('Nothing to compact yet', 'for shortcuts')
      try {
        t.delivered('compact-id')
        t.output(`${marker} Nothing to compact yet.\r\n? for shortcuts`)
        await painted(t.input)
        expect(t.refused.mock.calls).toEqual([['compact-id']])
        t.delivered('next-id')
        t.output(`\x1b[2J\x1b[H${marker} Nothing to compact yet.\r\n? for shortcuts`)
        await painted(t.input)
        expect(t.refused.mock.calls).toEqual([['compact-id']])
      } finally {
        t.dispose()
      }
    },
  )
  it('recognizes a fresh toast at the same screen position after disappearance', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      t.output('Nothing to compact yet.\r\nagy> ')
      t.delivered('new')
      t.output('\x1b[2J\x1b[Hagy> ')
      await painted(t.input)
      t.output('\x1b[2J\x1b[HNothing to compact yet.\r\nagy> ')
      await painted(t.input)
      expect(t.refused.mock.calls).toEqual([['new']])
    } finally {
      t.dispose()
    }
  })

  it('matches wrapped notifications but ignores quoted prose', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      t.input.resize(10, 80)
      t.delivered('new')
      t.output('The CLI said "Nothing to compact yet" in an earlier turn.\r\n')
      await painted(t.input)
      expect(t.refused).not.toHaveBeenCalled()
      t.output('Nothing to compact yet.\r\n')
      await painted(t.input)
      expect(t.refused.mock.calls).toEqual([['new']])
    } finally {
      t.dispose()
    }
  })
  it('ignores old notifications repainted in split frames, then sees a new one', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      t.output('Nothing to compact yet.\r\nagy> ')
      t.delivered('new-command')
      t.output('\x1b[2J\x1b[H')
      await painted(t.input)
      t.output('Nothing to com')
      await painted(t.input)
      t.output('pact yet.\r\nagy> ')
      await painted(t.input)
      expect(t.refused).not.toHaveBeenCalled()
      t.output('\r\nNothing to compact yet.\r\nagy> ')
      await painted(t.input)
      expect(t.refused.mock.calls).toEqual([['new-command']])
    } finally {
      t.dispose()
    }
  })

  it('keeps the start of a long output and attributes it to the delivered command', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      t.delivered('refused-command')
      t.output(`Nothing to compact yet.\r\n${'footer '.repeat(900)}`)
      await painted(t.input)
      expect(t.refused.mock.calls).toEqual([['refused-command']])
      t.delivered('next-command')
      t.output('\r\nCompaction completed.\r\nagy> ')
      await painted(t.input)
      expect(t.refused.mock.calls).toEqual([['refused-command']])
    } finally {
      t.dispose()
    }
  })

  it('reads no screen rows once the command ended, whatever streams after it', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      t.delivered('done').onEnd!()
      t.output('Compaction completed.\r\nagy> ')
      await new Promise<void>((resolve) => t.input.flush(resolve))
      const before = t.input.stats.refusalRows
      for (let i = 0; i < 200; i++) t.output(`\x1b[${(i % 30) + 2};1Hstreamed answer line ${i}\x1b[K`)
      await new Promise<void>((resolve) => t.input.flush(resolve))
      expect(t.screen.armed).toBe(false)
      expect(t.input.stats.refusalRows).toBe(before)
      // Late refusal text of an ended command settles nothing.
      t.output('\r\nNothing to compact yet.\r\nagy> ')
      await painted(t.input)
      expect(t.refused).not.toHaveBeenCalled()
    } finally {
      t.dispose()
    }
  })

  it('while armed, reads only the rows a chunk changed', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      t.output('agy> ')
      t.delivered('pending')
      await new Promise<void>((resolve) => t.input.flush(resolve))
      const armedAt = t.input.stats.refusalRows
      for (let i = 0; i < 50; i++) t.output(`\x1b[5;1Hprogress ${i}\x1b[K`)
      await new Promise<void>((resolve) => t.input.flush(resolve))
      // One changed row per chunk, never the whole screen (80 rows) or history.
      expect(t.input.stats.refusalRows - armedAt).toBeLessThanOrEqual(50)
      expect(t.refused).not.toHaveBeenCalled()
    } finally {
      t.dispose()
    }
  })

  it('scrolls retained rows without translating the viewport or recounting it', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      t.output(Array.from({ length: 80 }, (_, row) => `line ${row}`).join('\r\n'))
      t.delivered('pending')
      await new Promise<void>((resolve) => t.input.flush(resolve))
      const screenRows = t.input.stats.screenRows
      const refusalRows = t.input.stats.refusalRows
      for (let row = 0; row < 200; row++) {
        t.output(`\r\nnext ${row}`)
      }
      await new Promise<void>((resolve) => t.input.flush(resolve))
      expect(t.input.stats.screenRows - screenRows).toBeLessThanOrEqual(400)
      expect(t.input.stats.refusalRows - refusalRows).toBeLessThanOrEqual(600)
      expect(t.input.lines[0]).toBe('next 120')
      expect(t.input.lines[79]).toBe('next 199')
      expect(t.refused).not.toHaveBeenCalled()
      t.output('\r\nNothing to compact yet.')
      await new Promise<void>((resolve) => t.input.flush(resolve))
      expect(t.refused.mock.calls).toEqual([['pending']])
    } finally {
      t.dispose()
    }
  })

  it('does not traverse retained damage on each line scrolled inside a chunk', async () => {
    const t = refusalOn('Nothing to compact yet', 'agy> ')
    try {
      await new Promise<void>((resolve) => t.input.flush(resolve))
      const iterator = vi.spyOn(t.input.changedRows, Symbol.iterator)
      t.output('line\r\n'.repeat(1000))
      await new Promise<void>((resolve) => t.input.flush(resolve))
      expect(iterator.mock.calls.length).toBeLessThanOrEqual(2)
    } finally {
      t.dispose()
    }
  })
})
