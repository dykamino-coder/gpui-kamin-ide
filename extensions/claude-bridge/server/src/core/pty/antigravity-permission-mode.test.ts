import { describe, expect, it, vi } from 'vitest'
import {
  antigravityInputGrammar,
  antigravityModeFrame,
  antigravityPermissionMode,
  antigravityPromptFrame,
} from './antigravity-permission-mode'
import { TerminalInputScreen } from './terminal-input-screen'
import { observeFrames } from './terminal-paint'

vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<object>()),
  lastAntigravityModels: () => [
    { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (Extra High)' },
    { id: 'future-model-ultra', name: 'Future Model (Ultra)' },
  ],
}))

describe('native Antigravity permission footer', () => {
  it.each([
    ['────', '> ', '────', 'es', '? for shortcuts auto · Gemini 4 Neon · low'],
    ['────', '> ', '────', '↑/↓ Navigate', '? for shortcuts auto · Gemini 4 Neon · low'],
  ])('rejects mixed idle/busy frames: %j', (...lines) => {
    expect(antigravityPromptFrame(lines)).toBe(false)
  })
  it('treats busy-looking text inside the bordered draft as data', () => {
    expect(
      antigravityPromptFrame(['────', '> ', 'esc to cancel', '────', '? for shortcuts auto · Gemini 4 Neon · low']),
    ).toBe(true)
  })
  it.each([
    ['composer', { row: 1, column: 2 }],
    ['footer', { row: 3, column: 0 }],
    ['history', { row: 0, column: 0 }],
  ])('uses the complete idle composer with the cursor in %s', (_name, cursor) => {
    const frame = ['────', '> ', '────', '? for shortcuts auto · Gemini 4 Neon · low']
    expect(antigravityPromptFrame(frame, cursor)).toBe(true)
    expect(antigravityPromptFrame([...frame.slice(0, 3), 'esc to cancelGemini 4 Neon · low'], cursor)).toBe(false)
    expect(antigravityPromptFrame([...frame.slice(0, 3), 'esGemini 4 Neon · low'], cursor)).toBe(false)
  })
  it.each([
    ['Gemini 4 Hydrogen · xhigh', true],
    ['Future Model · ultra', true],
    ['Gemini 4 Neon · low', true],
    ['eGemini 4 Neon · low', false],
    ['esGemini 4 Neon · low', false],
    ['esc Gemini 4 Neon · low', false],
    ['esc to cancelGemini 4 Neon · low', false],
    ['? for shortcuts auto · Future Model · ultra', true],
  ])('catalog composer readiness: %s', (footer, ready) => {
    expect(antigravityPromptFrame(['────', '> ', '────', footer], { row: 1, column: 2 })).toBe(ready)
  })
  it.each([
    ['? for shortcuts             plan · Gemini 4 Neon · low', 'plan'],
    ['? for shortcuts   accept-edits · Gemini 4 Neon', 'acceptEdits'],
    ['? for shortcuts       auto · Gemini 4 Neon', 'auto'],
    ['esc to cancelplan · Gemini 4 Neon · low', 'plan'],
    ['esc to cancelaccept-edits · Gemini 4 Neon · low', 'acceptEdits'],
    ['esc to cancelGemini 4 Neon · low', 'default'],
    ['? for shortcuts       Gemini 4 Neon · low', 'default'],
    ['esc to cancelau', undefined],
    ['esc to cancelGemini 4 Neon · lo', undefined],
    ['Plan mode: research & plan only (shift+tab to cycle)', undefined],
    ['The previous mode was plan · Gemini 4 Neon', undefined],
    ['? for shortcuts       Gemini 4 Neon', undefined],
    ['? for shortcuts       au', undefined],
  ])('reads only a complete native footer: %s', (line, mode) => {
    expect(antigravityPermissionMode([line])).toBe(mode)
  })

  it.each(['? for shortcuts au', 'response still being painted', ''])(
    'does not read a historical footer above %j',
    (tail) => {
      expect(antigravityPermissionMode(['? for shortcuts plan · Gemini', 'old output', tail])).toBeUndefined()
    },
  )

  it('observes rendered incremental mode changes, withholding a split repaint', async () => {
    const observe = vi.fn()
    const screen = new TerminalInputScreen(antigravityInputGrammar)
    observeFrames(screen, 'for shortcuts', antigravityModeFrame, (lines) => {
      const mode = antigravityPermissionMode(lines)
      if (mode) observe(mode)
    })
    try {
      const prompt = '\r\n─────────────────────────\r\n>\r\n─────────────────────────\r\n'
      screen.output(prompt + '? for shortcuts       plan · Gemini 4 Neon · low\x1b[3;3H')
      await expect.poll(() => observe.mock.calls.at(-1)).toEqual(['plan'])
      screen.output('\x1b[5;1H? for shortcuts       auto · Gemini 4 Neon · low\x1b[K\x1b[3;3H')
      await expect.poll(() => observe.mock.calls.at(-1)).toEqual(['auto'])
      observe.mockClear()
      screen.output('\x1b[2J\x1b[H? for shortcuts plan · Gemini')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(observe).not.toHaveBeenCalled()
      screen.output('\x1b[2J\x1b[H' + prompt + '? for shortcuts au\x1b[3;3H')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(observe).not.toHaveBeenCalled()
      screen.output('\x1b[5;1H\x1b[K? for shortcuts       accept-edits · Gemini 4 Neon · low\x1b[3;3H')
      await expect.poll(() => observe.mock.calls.at(-1)).toEqual(['acceptEdits'])
    } finally {
      screen.dispose()
    }
  })
})
