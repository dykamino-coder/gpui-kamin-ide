import { describe, expect, it } from 'vitest'
import { claudeInputGrammar } from './claude-input-grammar'
import { parseInputRegions, TerminalInputScreen } from './terminal-input-screen'
import startup from './__fixtures__/claude-w19-startup.json'
import { vi } from 'vitest'
import { antigravityInputGrammar } from './antigravity-permission-mode'

vi.mock('./antigravity-catalog', () => ({
  lastAntigravityModels: () => [{ id: 'model-low', name: 'model (Low)' }],
}))

const paint = (lines: string[]) => '\x1b[H\x1b[2J' + lines.join('\r\n')
const frame = (history: string[], draft = '') => [...history, '────────', `❯ ${draft}`, '────────', '? for shortcuts']
const flush = (screen: TerminalInputScreen) => new Promise<void>((resolve) => screen.flush(resolve))

describe('structural input ownership', { timeout: 0 }, () => {
  it.each([
    [claudeInputGrammar, '❯', '? for shortcuts'],
    [antigravityInputGrammar, '>', '? for shortcuts model · low'],
  ] as const)('keeps arbitrary multiline content opaque for %s', async (grammar, marker, hint) => {
    const controls = [
      '────',
      '────────',
      '▔▔▔▔',
      '┌─┐│└─┘',
      'Enter to continue · Esc to cancel',
      '? for shortcuts',
      '↑/↓ Navigate',
      'Keyboard: ↑↓ Navigate enter Select esc Cancel',
      '[1-1 of 1 items]',
      Array.from({ length: 4 }, (_, row) =>
        Array.from({ length: 32 }, (_, col) => String.fromCharCode(0x2500 + row * 32 + col)).join(''),
      ).join('\n'),
    ]
    for (const text of controls.flatMap((a) => controls.map((b) => `${a}\n${marker} quoted\n${b}\nafter`))) {
      const screen = new TerminalInputScreen(grammar)
      const lines = [...text.split('\n'), '────────', `${marker} start`, ...text.split('\n'), 'end', '────────', hint]
      const cursorRow = text.split('\n').length + 2
      screen.output(paint(lines) + `\x1b[${cursorRow};3H`)
      await flush(screen)
      expect(screen.current, text).toMatchObject({
        kind: 'composer',
        panel: 0,
        returned: 0,
        draft: `start\n${text}\nend`,
      })
      const panel =
        marker === '❯'
          ? ['▔▔▔▔▔▔▔▔', 'Rewind', `${marker} ${text}`, 'Enter to continue · Esc to cancel']
          : [`${marker} ${text}`, 'Keyboard: ↑↓ Navigate enter Select esc Cancel']
      screen.output(paint(panel.flatMap((line) => line.split('\n'))))
      await flush(screen)
      expect(screen.current, text).toMatchObject({ kind: 'panel', panel: 1, returned: 0 })
      screen.output(paint(lines) + `\x1b[${cursorRow};3H`)
      await flush(screen)
      expect(screen.current, text).toMatchObject({
        kind: 'composer',
        panel: 1,
        returned: 1,
        draft: `start\n${text}\nend`,
      })
      screen.dispose()
      // Quoted panel controls followed by more transcript are not a native panel.
      expect(parseInputRegions([...text.split('\n'), 'after transcript'], grammar)).toBeUndefined()
      // Native wrapped continuation rows are inset from the frame. Even a
      // quoted frame/prompt pair at the cursor cannot become its upper edge.
      const body = text.split('\n').map((line) => `  ${line}`)
      const rendered = ['────────', `${marker} start`, ...body, '  end', '────────', hint]
      for (const row of [1, 3, body.length + 1]) {
        const regions = parseInputRegions(rendered, grammar, { row, column: 3 })
        expect(regions, text).toMatchObject({ kind: 'composer', top: 0, draft: `start\n${body.join('\n')}\n  end` })
      }
    }
  })
  it.each(['', '\x1b[?1049h'])(
    'recognizes the recorded W19 Claude startup editor in either buffer %j',
    async (enter) => {
      const screen = new TerminalInputScreen(claudeInputGrammar)
      screen.resize(104, 30)
      // buildSessionEnv enables Claude's fullscreen renderer. The browser's W19
      // tap began after this native startup sequence (captured separately at W20).
      screen.output(enter)
      for (const chunk of startup) {
        screen.output(chunk)
        await flush(screen)
      }
      expect(screen.current).toMatchObject({ kind: 'composer', draft: '', panel: 0, returned: 0 })
      screen.dispose()
    },
  )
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

  it.each(
    ['', '\x1b[?1049h'].flatMap((buffer) =>
      ['(current)', '[BUG]', 'Rewind', 'Enter to continue · Esc to cancel'].map((label) => [buffer, label]),
    ),
  )('a rendered panel owns input in either buffer %j independently of selected text %s', async (buffer, label) => {
    const screen = new TerminalInputScreen(claudeInputGrammar)
    screen.output(buffer!)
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
  })

  it('buffer selection alone neither opens a panel nor closes one using an old retained editor', async () => {
    const screen = new TerminalInputScreen(claudeInputGrammar)
    screen.output('\x1b[?1049h')
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'unknown', panel: 0, returned: 0 })
    screen.output('\x1b[?1049l' + paint(frame(['history'])))
    await flush(screen)
    expect(screen.current.kind).toBe('composer')
    screen.output('\x1b[?1049h' + paint(['▔▔▔▔▔▔▔▔', 'Rewind', '❯ [BUG]', 'Enter to continue · Esc to cancel']))
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'panel', panel: 1 })
    screen.output('\x1b[?1049l')
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'panel', returned: 0, complete: false })
    screen.output(paint(frame(['history'])))
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'composer', panel: 1, returned: 1 })
    screen.dispose()
  })

  it.each(['', '\x1b[?1049h'])('retains structural transitions within one output packet %j', async (buffer) => {
    const screen = new TerminalInputScreen(claudeInputGrammar)
    const observed: string[] = []
    screen.subscribe((facts) => observed.push(facts.kind))
    screen.output(
      buffer +
        paint(['▔▔▔▔▔▔▔▔', 'Rewind', '❯ [BUG] (current)', 'Enter to continue · Esc to cancel']) +
        (buffer ? '\x1b[?1049l' : '') +
        paint(frame(['history'])),
    )
    await flush(screen)
    expect(observed).toContain('panel')
    expect(screen.current).toMatchObject({ kind: 'composer', panel: 1, returned: 1 })
    screen.dispose()
  })

  // Live 1.0.167: Claude's renderer repaints only the cells that change. Typing
  // and erasing rewrote the prompt row alone, so the editor never counted as
  // freshly painted again and its draft stayed "unknown": the console kept the
  // queue and the mode change waiting with an empty composer on screen.
  it('an edit inside the shown composer updates its draft from the rows it repaints (recorded bytes)', async () => {
    const screen = new TerminalInputScreen(claudeInputGrammar)
    const history = Array.from({ length: 15 }, (_, i) => `history ${i}`)
    screen.output(paint(frame(history)))
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'composer', draft: '', complete: true })
    screen.output('\x1b[H\r\x1b[2C\x1b[16Bxyz\x1b[7m \x1b[27m\x1b[20;1H\x1b[17;6H')
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'composer', draft: 'xyz', complete: true })
    screen.output('\x1b[H\r\x1b[2C\x1b[16B\x1b[7m \x1b[27m\x1b[K\x1b[20;1H\x1b[17;3H')
    await flush(screen)
    expect(screen.current).toMatchObject({ kind: 'composer', draft: '', complete: true })
    screen.dispose()
  })

  it('a repaint of the editor rows alone cannot close a panel', async () => {
    const screen = new TerminalInputScreen(claudeInputGrammar)
    const history = Array.from({ length: 15 }, (_, i) => `history ${i}`)
    screen.output(paint(frame(history)))
    await flush(screen)
    screen.output(paint([...history, '▔▔▔▔▔▔▔▔', 'Rewind', '❯ [BUG]', 'Enter to continue · Esc to cancel']))
    await flush(screen)
    expect(screen.current.kind).toBe('panel')
    screen.output('\x1b[H\r\x1b[2C\x1b[16Bxyz')
    await flush(screen)
    expect(screen.current.kind).toBe('panel')
    screen.dispose()
  })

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
