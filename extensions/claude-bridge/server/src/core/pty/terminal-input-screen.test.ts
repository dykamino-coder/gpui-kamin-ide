import { describe, expect, it } from 'vitest'
import { claudeInputGrammar } from './claude-input-grammar'
import { parseInputRegions, TerminalInputScreen } from './terminal-input-screen'

const paint = (lines: string[]) => '\x1b[H\x1b[2J' + lines.join('\r\n')
const frame = (history: string[], draft = '') => [...history, '────────', `❯ ${draft}`, '────────', '? for shortcuts']
const flush = (screen: TerminalInputScreen) => new Promise<void>((resolve) => screen.flush(resolve))

describe('structural input ownership', () => {
  it('generates history/draft/cursor/chunk variations without interpreting their text as controls', async () => {
    const labels = [
      '(current)',
      '[BUG]',
      'esc to cancel',
      'Rewind',
      'Enter to continue · Esc to cancel',
      '↑/↓ Navigate',
    ]
    for (const label of labels) {
      for (const cursor of ['\x1b[1;1H', '\x1b[4;1H', '\x1b[5;1H']) {
        const bytes = paint(frame([label], label)) + cursor
        for (const split of [0, Math.floor(bytes.length / 2), bytes.length - 1]) {
          const screen = new TerminalInputScreen(claudeInputGrammar)
          screen.output(bytes.slice(0, split))
          screen.output(bytes.slice(split))
          await flush(screen)
          expect(screen.current.kind, `${label}/${split}/${cursor}`).toBe('composer')
          expect(screen.current.draft).toBe(label)
          screen.dispose()
        }
      }
    }
  })

  it.each(['(current)', '[BUG]', 'Rewind', 'Enter to continue · Esc to cancel'])(
    'a normal-buffer panel owns input independently of selected text %s',
    async (label) => {
      const screen = new TerminalInputScreen(claudeInputGrammar)
      screen.output(paint(frame(['history'])))
      await flush(screen)
      screen.output(paint(['history', '▔▔▔▔▔▔▔▔', 'Rewind', `❯ ${label}`, 'Enter to continue · Esc to cancel']))
      await flush(screen)
      expect(screen.current.kind).toBe('panel')
      // Partial history/footer paint cannot close the panel.
      screen.output('\x1b[1;1Hnew history')
      await flush(screen)
      expect(screen.current.kind).toBe('panel')
      screen.output(paint(frame(['next history'])))
      await flush(screen)
      expect(screen.current).toMatchObject({ kind: 'composer', panel: 1, returned: 1, draft: '' })
      screen.dispose()
    },
  )

  it('a historical panel footer above a fresh composer cannot retain input ownership', () => {
    expect(
      parseInputRegions(frame(['▔▔▔▔▔▔▔▔', 'Rewind', 'Enter to continue · Esc to cancel']), claudeInputGrammar)?.kind,
    ).toBe('composer')
  })

  it('a freshly repainted viewport-clipped editor closes the panel without a visible lower rule', async () => {
    const screen = new TerminalInputScreen(claudeInputGrammar)
    screen.resize(120, 9)
    screen.output(paint(['▔▔▔▔▔▔▔▔', 'Rewind', '❯ [BUG]', 'Enter to continue · Esc to cancel']))
    await flush(screen)
    expect(screen.current.kind).toBe('panel')
    screen.output(paint(['history', '', '', '', '', '', '────────', '❯ Read this file', 'wrapped path']))
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'composer', returned: 1, draft: 'Read this file\nwrapped path' })
    screen.dispose()
  })
})
