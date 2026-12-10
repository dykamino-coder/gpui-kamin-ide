import { describe, expect, it } from 'vitest'
import { claudeInputGrammar } from './claude-input-grammar'
import { parseInputRegions, TerminalInputScreen } from './terminal-input-screen'

// A named Claude chat draws its name into the editor's upper rule
// ("──────── PARITY-H1 ─", stand 10.12). The editor is still the editor: after
// /rewind and Escape, a chat that did not see it again held every message as
// "The native console picker owns input" until the CLI restarted.

const paint = (lines: string[]) => '\x1b[H\x1b[2J' + lines.join('\r\n')
const flush = (screen: TerminalInputScreen) => new Promise<void>((resolve) => screen.flush(resolve))
const rule = '─'.repeat(60)
const named = (draft = '') => [
  '● OK',
  '',
  '─'.repeat(48) + ' PARITY-H1 ─',
  `❯ ${draft}`,
  rule,
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
]

describe('editor whose upper rule carries the chat name', () => {
  it('is the composer, with its draft', () => {
    expect(parseInputRegions(named('hello'), claudeInputGrammar)).toMatchObject({
      kind: 'composer',
      top: 2,
      bottom: 4,
      draft: 'hello',
    })
  })

  it('is seen again after a picker closes', async () => {
    const screen = new TerminalInputScreen(claudeInputGrammar)
    screen.output(paint(named()) + '\x1b[4;3H')
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'composer', panel: 0, returned: 0 })
    screen.output(paint(['▔'.repeat(60), 'Rewind', '❯ (current)', 'Enter to continue · Esc to cancel']))
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'panel', panel: 1 })
    screen.output(paint(named()) + '\x1b[4;3H')
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'composer', panel: 1, returned: 1, draft: '' })
  })

  it('does not take a titled line of different width, or a titled lower rule, for the editor', () => {
    const short = ['─'.repeat(20) + ' note ─', '❯ quoted', rule, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
    expect(parseInputRegions(short, claudeInputGrammar)).toBeUndefined()
    const lower = [rule, '❯ ', '─'.repeat(48) + ' PARITY-H1 ─', '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
    expect(parseInputRegions(lower, claudeInputGrammar)).toBeUndefined()
  })
})
