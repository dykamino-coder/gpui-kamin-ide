import { describe, expect, it } from 'vitest'
import { claudeInputGrammar } from './claude-input-grammar'
import { TerminalInputScreen } from './terminal-input-screen'

// A panel owns input only while it is on screen. When what replaced it is a
// screen no grammar region matches, the panel used to keep owning input for
// good: every later message waited for a picker nobody could see or close.

const paint = (lines: string[]) => '\x1b[H\x1b[2J' + lines.join('\r\n')
const flush = (screen: TerminalInputScreen) => new Promise<void>((resolve) => screen.flush(resolve))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const rewind = ['▔'.repeat(40), 'Rewind', '❯ (current)', 'Enter to continue · Esc to cancel']

async function withPanel(): Promise<TerminalInputScreen> {
  const screen = new TerminalInputScreen(claudeInputGrammar)
  screen.output(paint(rewind))
  await flush(screen)
  expect(screen.current).toMatchObject({ kind: 'panel', panel: 1 })
  return screen
}

describe('a panel that left the screen', () => {
  it('stops owning input when an unrecognised screen replaced it', async () => {
    const screen = await withPanel()
    screen.output(paint(['● OK', '', 'a screen this grammar does not know']))
    await flush(screen)
    await wait(250)
    expect(screen.current.kind).toBe('unknown')
    screen.dispose()
  })

  it('keeps owning input across a clear and repaint of the same panel', async () => {
    const screen = await withPanel()
    screen.output('\x1b[H\x1b[2J')
    await flush(screen)
    screen.output(rewind.join('\r\n'))
    await flush(screen)
    await wait(250)
    expect(screen.current).toMatchObject({ kind: 'panel', panel: 1 })
    screen.dispose()
  })

  it('keeps owning input while only part of it was painted over', async () => {
    const screen = await withPanel()
    screen.output('\x1b[4;1H\x1b[Ksomething else')
    await flush(screen)
    await wait(250)
    expect(screen.current.kind).toBe('panel')
    screen.dispose()
  })
})
