import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROMPT_QUIET_MS, PromptFooter, type PromptFooterOptions } from './prompt-footer'
import { AGY_KEYS_ELSEWHERE, AGY_KEYS_NAVIGATE, AGY_PROMPT_READY } from '../engine/engines'
import { antigravityPromptFooter } from './antigravity-permission-mode'
vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<object>()),
  lastAntigravityModels: () => [
    { id: 'model-low', name: 'model (Low)' },
    { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  ],
}))

const footer = (extra: Partial<PromptFooterOptions> = {}) =>
  new PromptFooter({ prompt: AGY_PROMPT_READY, elsewhere: AGY_KEYS_ELSEWHERE, navigation: AGY_KEYS_NAVIGATE, ...extra })

describe("agy's prompt footer", () => {
  it.each([
    ['cursor in composer', '\x1b[2A\r\x1b[3C', true],
    ['complete composer with cursor in footer', '', true],
    ['complete composer with cursor in history', '\x1b[4A\r', true],
    ['partial footer', '\x1b[2K\r? for shortcuts au\x1b[2A\r\x1b[3C', false],
    ['partial labeled footer', '\x1b[2K\r? for shortcuts plan · G\x1b[2A\r\x1b[3C', false],
    ['partial busy hint with retained model', '\x1b[2K\resc to            Gemini 4 Neon · low\x1b[2A\r\x1b[3C', false],
    ['history after frame', '\r\nThis is an old composer.', false],
  ] as const)('accepts only active input: %s', async (_name, suffix, ready) => {
    vi.useFakeTimers({ now: 1000 })
    const f = footer({ frame: antigravityPromptFooter })
    try {
      f.output('history\r\n────────────\r\n> input\r\n────────────\r\n? for shortcuts auto · model · low' + suffix)
      await vi.runOnlyPendingTimersAsync()
      vi.advanceTimersByTime(400)
      expect(f.ready(0)).toBe(ready)
    } finally {
      f.dispose()
    }
  })
  it.each(['', 'history only', '────────────\r\n> input\r\n────────────\r\nesc to            Gemini 4 Neon · low'])(
    'revokes alternate ownership independently of normal-frame readiness: %s',
    async (normal) => {
      vi.useFakeTimers({ now: 1000 })
      const f = footer({ frame: antigravityPromptFooter })
      try {
        f.output('\x1b[?1049h\x1b[H\x1b[2J↑/↓ Navigate')
        await vi.runOnlyPendingTimersAsync()
        expect(f.arrowsNavigate()).toBe(true)
        f.output('\x1b[?1049l\x1b[H\x1b[2J' + normal)
        await vi.runOnlyPendingTimersAsync()
        vi.advanceTimersByTime(400)
        expect(f.arrowsNavigate()).toBe(false)
        expect(f.ready(0)).toBe(false)
        expect(f.wait(1000)).not.toMatch(/menu, panel or picker/)
      } finally {
        f.dispose()
      }
    },
  )
  it.each(['Rewind Conversation', '↑/↓ Navigate', 'esc to cancel', '(current)\r\n[BUG]'])(
    'reads the bordered composer after rewind, excluding history: %s',
    async (history) => {
      vi.useFakeTimers({ now: 1000 })
      const f = footer({ frame: antigravityPromptFooter })
      try {
        f.output('\x1b[?1049h\x1b[H\x1b[2JRewind Conversation\r\n> (current)')
        await vi.runOnlyPendingTimersAsync()
        expect(f.arrowsNavigate()).toBe(true)
        expect(f.ready(0)).toBe(false)
        vi.advanceTimersByTime(10)
        // Native return after fast ↑+Enter: the model footer has no shortcuts
        // hint, while arbitrary old text is repainted above the composer.
        f.output(
          `\x1b[?1049l\x1b[H\x1b[2J${history}\r\n\r\n────────────\r\n> restored text\r\n────────────\r\nGemini 4 Neon · low\x1b[2A\r\x1b[3C`,
        )
        await vi.runOnlyPendingTimersAsync()
        vi.advanceTimersByTime(400)
        expect(f.ready(1000)).toBe(true)
        expect(f.wait(1000)).toBeUndefined()
        expect(f.arrowsNavigate()).toBe(false)
        f.output('\x1b[H\x1b[2J────────────\r\n>\r\n────────────\r\nesc to cancel Gemini 4 Neon · low')
        await vi.runOnlyPendingTimersAsync()
        expect(f.ready(0)).toBe(false)
      } finally {
        f.dispose()
      }
    },
  )
  it('retains a confirmed prompt through cursor and unrelated output chunks', () => {
    vi.useFakeTimers({ now: 1000 })
    const f = footer()
    f.output('↑/↓ Navigate · esc to cancel')
    vi.advanceTimersByTime(10)
    f.output('\r\n? for shortcuts')
    for (const chunk of ['\x1b[?25h', '\x1b[3A\x1b[2C', '\r\n{}']) f.output(chunk)
    vi.advanceTimersByTime(400)
    expect(f.ready(1000)).toBe(true)
    expect(f.arrowsNavigate()).toBe(false)
  })

  it('retains menu ownership through a silent redraw and a partial new hint', () => {
    vi.useFakeTimers({ now: 1000 })
    const f = footer()
    f.output('↑/↓ Navigate · esc to cancel')
    vi.advanceTimersByTime(PROMPT_QUIET_MS)
    f.wait(1000)
    expect(f.arrowsNavigate()).toBe(true)
    f.output('↑/↓ Navi')
    vi.advanceTimersByTime(3 * PROMPT_QUIET_MS)
    expect(f.wait(1000)).toBeDefined()
    expect(f.arrowsNavigate()).toBe(true)
  })

  it('does not accept a prompt hint quoted in prose', () => {
    vi.useFakeTimers({ now: 1000 })
    const f = footer()
    f.output('↑/↓ Navigate')
    f.output('\r\nThe help says "? for shortcuts" to explain the footer.\r\n')
    vi.advanceTimersByTime(400)
    expect(f.ready(0)).toBe(false)
    expect(f.arrowsNavigate()).toBe(true)
  })
  it('rev59-1: revokes quiet readiness for a navigation hint completed across chunks', () => {
    vi.useFakeTimers({ now: 1000 })
    const f = footer()
    f.wait(1000)
    vi.advanceTimersByTime(PROMPT_QUIET_MS)
    f.wait(1000)
    vi.advanceTimersByTime(PROMPT_QUIET_MS)
    expect(f.wait(1000)).toBeDefined()
    f.output('↑/↓ Navi')
    f.output('gate')
    expect(f.wait(1000)).toMatch(/menu, panel or picker/)
  })

  it('rev59-2: keeps navigation ownership when cancel is the last hint of the same menu', () => {
    const f = footer()
    f.output('↑/↓ Navigate · enter Select\r\nesc to cancel')
    expect(f.arrowsNavigate()).toBe(true)
    f.output('\r\n? for shortcuts')
    expect(f.arrowsNavigate()).toBe(false)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is ready once its prompt hint came back after the hand-off and settled, not while a picker shows', () => {
    vi.useFakeTimers({ now: 1000 })
    const f = footer()
    f.output('>\r\n? for shortcuts')
    vi.advanceTimersByTime(400)
    expect(f.ready(0)).toBe(true)
    // A command menu, then /rewind's picker: the keys are elsewhere.
    const handOff = Date.now()
    f.output('\x1b[2K  ↑/↓ Navigate · enter Select · tab Complete\r\nesc to cancel')
    f.output('Rewind Conversation\r\n> (current)\r\nKeyboard: ↑/↓ Navigate  enter Select  esc Cancel')
    vi.advanceTimersByTime(400)
    expect(f.ready(handOff)).toBe(false)
    expect(f.arrowsNavigate()).toBe(true)
    // Esc: the prompt's hint, split between two chunks; ready after settling.
    vi.advanceTimersByTime(10)
    f.output('\r\n? for sho')
    f.output('\x1b[1mrtcuts\x1b[0m Gemini 4 · low')
    expect(f.ready(handOff)).toBe(false)
    vi.advanceTimersByTime(400)
    expect(f.ready(handOff)).toBe(true)
    expect(f.arrowsNavigate()).toBe(false)
  })

  it('needs the hint again after a hand-off: one shown before it does not count', () => {
    vi.useFakeTimers({ now: 1000 })
    const f = footer()
    f.output('? for shortcuts')
    vi.advanceTimersByTime(400)
    expect(f.ready(Date.now())).toBe(false)
    // A notice repainted above the footer leaves the prompt's hint last.
    f.output(' ┃ esc to dismiss\r\n? for shortcuts')
    vi.advanceTimersByTime(400)
    expect(f.ready(1000)).toBe(true)
  })

  it('asks for a repaint when the footer stays unseen on a quiet screen, and reads its answer', () => {
    vi.useFakeTimers({ now: 1000 })
    const redraw = vi.fn()
    const f = footer({ redraw })
    f.output('? for shortcuts')
    const handOff = Date.now()
    // A command's output that names hints but leaves the footer line alone.
    f.output('\r\nShortcuts: ↑/↓ Navigate history\r\n')
    expect(f.wait(handOff)).toMatch(/menu, panel or picker/)
    vi.advanceTimersByTime(PROMPT_QUIET_MS)
    expect(f.wait(handOff)).toBeDefined()
    expect(redraw).toHaveBeenCalledTimes(1)
    // The repaint ends with the real footer line.
    f.output('Shortcuts: ↑/↓ Navigate history\r\n>\r\n? for shortcuts')
    vi.advanceTimersByTime(400)
    expect(f.wait(handOff)).toBeUndefined()
  })

  it('keeps waiting when a repaint brings no confirmed footer', () => {
    vi.useFakeTimers({ now: 1000 })
    const assumed = vi.fn()
    const f = footer({ redraw: () => {}, assumed })
    f.output('? for shortcuts')
    const handOff = Date.now()
    f.output('\r\nContext: 31k of 1M\r\n')
    expect(f.wait(handOff)).toBe('its prompt has not come back yet')
    vi.advanceTimersByTime(PROMPT_QUIET_MS)
    expect(f.wait(handOff)).toBeDefined()
    vi.advanceTimersByTime(PROMPT_QUIET_MS)
    expect(f.wait(handOff)).toBeDefined()
    expect(assumed).not.toHaveBeenCalled()
  })

  it('keeps waiting, with the hint it saw, while a picker stays open on a quiet screen', () => {
    vi.useFakeTimers({ now: 1000 })
    const redraw = vi.fn()
    const f = footer({ redraw })
    const handOff = Date.now()
    f.output('Rewind Conversation\r\n> (current)\r\nKeyboard: ↑/↓ Navigate  enter Select  esc Cancel')
    vi.advanceTimersByTime(PROMPT_QUIET_MS)
    f.wait(handOff)
    f.output('Rewind Conversation\r\nKeyboard: ↑/↓ Navigate  enter Select  esc Cancel')
    vi.advanceTimersByTime(10 * PROMPT_QUIET_MS)
    expect(f.wait(handOff)).toMatch(/"↑\/↓ Navigate"/)
    expect(redraw).toHaveBeenCalledTimes(1)
  })
})
