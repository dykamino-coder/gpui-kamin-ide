import { afterEach, describe, expect, it, vi } from 'vitest'
import { typeWhenReady, visibleText } from './terminal-type-when-ready'

afterEach(() => {
  vi.useRealTimers()
})

function typer(timeoutMs = 1000) {
  vi.useFakeTimers()
  const write = vi.fn()
  const hint = vi.fn()
  const auto = typeWhenReady({ ready: '? for shortcuts', text: '/usage', write, hint, timeoutMs, delayMs: 10 })
  return { auto, write, hint }
}

describe('typing a TUI command when the prompt shows', () => {
  it('reads the visible text through colours, cursor moves, titles and charset switches', () => {
    expect(visibleText('\x1b]0;title\x07\x1b(B\x1b[2m?\x1b[1Cfor\x1b[0m\x1b[5;1Hshortcuts\r\n')).toBe('?forshortcuts')
    expect(visibleText('\x1b]8;;https://x\x1b\\link\x1b]8;;\x1b\\')).toBe('link')
    // A DCS reply (XTGETTCAP) carries no visible text.
    expect(visibleText('\x1bP1+r544e=787465726d\x1b\\? for shortcuts')).toBe('?forshortcuts')
    // A sequence cut at the end of a chunk is not read as text.
    expect(visibleText('? for\x1b[1')).toBe('?for')
  })

  it('gives up after the timeout and tells the user to type the command', () => {
    const { auto, write, hint } = typer()
    auto.output('Signing in...')
    vi.advanceTimersByTime(1000)
    expect(hint).toHaveBeenCalledWith('Type /usage')
    auto.output('? for shortcuts')
    vi.advanceTimersByTime(100)
    expect(write).not.toHaveBeenCalled()
  })

  it('does not time out once the prompt was found', () => {
    const { auto, write, hint } = typer()
    vi.advanceTimersByTime(900)
    auto.output('? for shortcuts')
    vi.advanceTimersByTime(1000)
    expect(write.mock.calls).toEqual([['/usage'], ['\r']])
    expect(hint).not.toHaveBeenCalled()
  })

  it('does not press Enter when the user types between the text and Enter', () => {
    const { auto, write } = typer()
    auto.output('? for shortcuts')
    vi.advanceTimersByTime(10)
    auto.userInput()
    vi.advanceTimersByTime(100)
    expect(write.mock.calls).toEqual([['/usage']])
  })

  it('stops when the console closes', () => {
    const { auto, write, hint } = typer()
    auto.output('? for shortcuts')
    auto.dispose()
    vi.advanceTimersByTime(2000)
    expect(write).not.toHaveBeenCalled()
    expect(hint).not.toHaveBeenCalled()
  })
})
