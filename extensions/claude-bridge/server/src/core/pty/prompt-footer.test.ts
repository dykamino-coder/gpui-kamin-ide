import { afterEach, describe, expect, it, vi } from 'vitest'
import { PromptFooter } from './prompt-footer'
import { AGY_KEYS_ELSEWHERE, AGY_PROMPT_READY } from '../engine/engines'

const footer = () => new PromptFooter(AGY_PROMPT_READY, AGY_KEYS_ELSEWHERE)

describe("agy's prompt footer", () => {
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
    // Esc: the prompt's hint, split between two chunks; ready after settling.
    vi.advanceTimersByTime(10)
    f.output('\r\n? for sho')
    f.output('\x1b[1mrtcuts\x1b[0m Gemini 4 · low')
    expect(f.ready(handOff)).toBe(false)
    vi.advanceTimersByTime(400)
    expect(f.ready(handOff)).toBe(true)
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
})
