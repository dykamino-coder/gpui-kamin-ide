import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROMPT_QUIET_MS, PromptFooter, REPAINT_MAX_GAP_MS, type PromptFooterOptions } from './prompt-footer'
import { antigravityInputGrammar, antigravitySurveyDismissKey } from './antigravity-permission-mode'
import { claudeInputGrammar } from './claude-input-grammar'
import {
  clearSessionInputState,
  getSessionInputSnapshot,
  reconcileSessionInputSurface,
  writeCoordinatedInput,
} from './session-input-coordinator'
import type { PtySession } from '../types/pty'
vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<object>()),
  lastAntigravityModels: () => [
    { id: 'model-low', name: 'model (Low)' },
    { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  ],
}))

const footer = (extra: Partial<PromptFooterOptions> = {}) =>
  new PromptFooter({ grammar: antigravityInputGrammar, ...extra })
const frame = (hint = '? for shortcuts auto · model · low', history = 'history') =>
  `\x1b[H\x1b[2J${history}\r\n────────────\r\n> input\r\n────────────\r\n${hint}`
const panel =
  '\x1b[?1049h\x1b[H\x1b[2JRewind Conversation\r\n> (current)\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel'
const flush = (f: PromptFooter) => new Promise<void>((resolve) => f.screen.flush(resolve))

describe('retained input ownership', () => {
  it.each([antigravityInputGrammar, claudeInputGrammar])(
    'observes a freshly repainted identical composer after a handoff: %s',
    async (grammar) => {
      const f = footer({ grammar })
      const prompt = grammar === claudeInputGrammar ? '❯ ' : '> '
      const hint = grammar === claudeInputGrammar ? '? for shortcuts' : 'Gemini 4 Neon · low'
      const repaint = `\x1b[2;1H────────────\x1b[3;1H${prompt}\x1b[4;1H────────────\x1b[5;1H${hint}`
      try {
        f.output('\x1b[H\x1b[2Jhistory' + repaint)
        await flush(f)
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 450 })
        const handoff = Date.now()
        expect(f.ready(handoff)).toBe(false)
        vi.setSystemTime(handoff + 1)
        f.output(repaint)
        await flush(f)
        vi.setSystemTime(handoff + 451)
        expect(f.ready(handoff)).toBe(true)
      } finally {
        f.dispose()
      }
    },
  )
  it.each([
    [antigravityInputGrammar, frame()],
    [claudeInputGrammar, '\x1b[H\x1b[2Jhistory\r\n────────────\r\n❯ input\r\n────────────\r\n? for shortcuts'],
  ] as const)(
    'withdraws both normal and urgent admission on partial composer or picker redraw: %s',
    async (grammar, full) => {
      const f = footer({ grammar })
      try {
        f.output(full)
        await flush(f)
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 450 })
        expect(f.ready(0)).toBe(true)
        f.output('\x1b[3;1H\x1b[2Kes')
        await flush(f)
        expect(f.ready(0)).toBe(false)
        expect(f.wait(0, true)).toBeDefined()
        f.output('\x1b[3;1H\x1b[2K> partial')
        await flush(f)
        expect(f.ready(0)).toBe(false)
        // The immediate path must consume the same admission decision.
        expect(f.wait(0, true)).toBeDefined()
        f.output('\x1b[H\x1b[2J> selected\r\n↑/↓ Navigate')
        await flush(f)
        expect(f.wait(0, true)).toBeDefined()
        f.output(full)
        await flush(f)
        vi.setSystemTime(Date.now() + 450)
        expect(f.ready(0)).toBe(true)
      } finally {
        f.dispose()
      }
    },
  )
  afterEach(() => vi.useRealTimers())

  it.each(
    ['', '\x1b[?1049h'].flatMap((buffer) =>
      ['Keyboard: ↑↓ Navigate enter Select esc Cancel', '[3-3 of 3 items]'].flatMap((control) =>
        ['(current)', '[BUG]', 'Enter to continue · Esc to cancel'].map((label) => [buffer, control, label]),
      ),
    ),
  )('recognizes rendered navigation controls in either buffer %j / %s / %s', async (buffer, control, label) => {
    const f = footer()
    try {
      f.output(buffer! + frame())
      await flush(f)
      // W19's clipped picker leaves an old composer above its selected row.
      f.output(frame() + `\r\nRewind Conversation\r\n> ${label}\r\n${control}`)
      await flush(f)
      expect(f.arrowsNavigate()).toBe(true)
      expect(f.ready(0)).toBe(false)
      f.output(frame())
      await flush(f)
      vi.useFakeTimers({ now: Date.now() + 400 })
      expect(f.ready(0)).toBe(true)
      expect(f.arrowsNavigate()).toBe(false)
    } finally {
      f.dispose()
    }
  })

  it.each([
    ['cursor in composer', '\x1b[2A\r\x1b[3C', true],
    ['cursor in footer', '', true],
    ['cursor in history', '\x1b[4A\r', true],
    ['partial footer', '\x1b[2K\r? for shortcuts au', false],
    ['partial labeled footer', '\x1b[2K\r? for shortcuts plan · G', false],
    ['partial busy hint', '\x1b[2K\resc to            Gemini 4 Neon · low', false],
    ['history below editor', '\r\nThis is an old composer.', false],
  ] as const)('accepts the complete region independently of %s', async (_name, suffix, ready) => {
    const f = footer()
    try {
      f.output(frame() + suffix)
      await flush(f)
      vi.useFakeTimers({ now: Date.now() + 400 })
      expect(f.ready(0)).toBe(ready)
    } finally {
      f.dispose()
    }
  })

  it.each(['', 'history only', '────────────\r\n> input\r\n────────────\r\nesc to            Gemini 4 Neon · low'])(
    'keeps panel ownership across an unconfirmed return: %s',
    async (normal) => {
      const f = footer()
      try {
        f.output(panel)
        await flush(f)
        expect(f.arrowsNavigate()).toBe(true)
        f.output('\x1b[?1049l\x1b[H\x1b[2J' + normal)
        await flush(f)
        expect(f.ready(0)).toBe(false)
        expect(f.wait(Date.now())).toMatch(/menu, panel or picker/)
      } finally {
        f.dispose()
      }
    },
  )

  it.each(['Rewind Conversation', '↑/↓ Navigate', 'esc to cancel', '(current)\r\n[BUG]'])(
    'excludes arbitrary history after a full return: %s',
    async (history) => {
      const f = footer()
      try {
        f.output(panel)
        await flush(f)
        f.output('\x1b[?1049l' + frame('Gemini 4 Neon · low', history))
        await flush(f)
        vi.useFakeTimers({ now: Date.now() + 400 })
        expect(f.ready(0)).toBe(true)
        expect(f.arrowsNavigate()).toBe(false)
        vi.useRealTimers()
        f.output(frame('esc to cancel Gemini 4 Neon · low'))
        await flush(f)
        expect(f.ready(0)).toBe(false)
      } finally {
        f.dispose()
      }
    },
  )

  it('retains a confirmed editor through cursor-only output without renewing its observation', async () => {
    const f = footer()
    try {
      f.output(frame())
      await flush(f)
      const handoff = Date.now()
      f.output('\x1b[?25h\x1b[2A\x1b[2C')
      await flush(f)
      vi.useFakeTimers({ now: Date.now() + 400 })
      expect(f.ready(0)).toBe(true)
      expect(f.ready(handoff)).toBe(false)
    } finally {
      f.dispose()
    }
  })

  it('does not infer editor ownership from a quoted hint or a partial menu repaint', async () => {
    const f = footer()
    try {
      f.output(panel)
      await flush(f)
      f.output('\r\nThe help says "? for shortcuts".\r\n↑/↓ Navi')
      await flush(f)
      expect(f.arrowsNavigate()).toBe(true)
      expect(f.ready(0)).toBe(false)
    } finally {
      f.dispose()
    }
  })

  it('recognizes a navigation footer completed across output chunks', async () => {
    const f = footer()
    try {
      f.output(frame('↑/↓ Navi'))
      await flush(f)
      f.output('gate · enter Select\r\nesc to cancel')
      await flush(f)
      expect(f.arrowsNavigate()).toBe(true)
      f.output('\r\n? for shortcuts')
      await flush(f)
      expect(f.arrowsNavigate()).toBe(true)
    } finally {
      f.dispose()
    }
  })

  it('requires a fresh complete editor after handoff and a panel', async () => {
    const f = footer()
    try {
      // The clock moves only where the test says: a hand-off and a frame never share a millisecond.
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
      f.output(frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 10)
      const handoff = Date.now()
      vi.setSystemTime(handoff + 10)
      f.output(panel)
      await flush(f)
      expect(f.ready(handoff)).toBe(false)
      f.output('\x1b[?1049l' + frame('? for sho'))
      await flush(f)
      expect(f.ready(handoff)).toBe(false)
      f.output('rtcuts auto · model · low')
      await flush(f)
      vi.setSystemTime(Date.now() + 400)
      expect(f.ready(handoff)).toBe(true)
      expect(f.arrowsNavigate()).toBe(false)
    } finally {
      f.dispose()
    }
  })

  it('repaints a quiet console with growing pauses; silence never establishes readiness', async () => {
    const redraw = vi.fn()
    const f = footer({ redraw })
    try {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
      f.output('Context: 31k of 1M\r\nThe help says ? for shortcuts')
      await flush(f)
      vi.setSystemTime(Date.now() + 10)
      const handoff = Date.now()
      vi.setSystemTime(handoff + PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBeDefined()
      expect(f.wait(handoff)).toBeDefined()
      expect(redraw).toHaveBeenCalledTimes(1)
      // The next request waits twice as long as the one before it.
      vi.setSystemTime(Date.now() + 2 * PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBeDefined()
      expect(redraw).toHaveBeenCalledTimes(2)
      vi.setSystemTime(Date.now() + 2 * PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBeDefined()
      expect(redraw).toHaveBeenCalledTimes(2)
      vi.setSystemTime(Date.now() + 2 * PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBeDefined()
      expect(redraw).toHaveBeenCalledTimes(3)
      // An hour of a queue asking every second: one request per longest pause.
      for (let second = 0; second < 3600; second++) {
        vi.setSystemTime(Date.now() + 1000)
        expect(f.wait(handoff)).toBeDefined()
      }
      expect(redraw.mock.calls.length).toBeGreaterThan(3600_000 / REPAINT_MAX_GAP_MS - 5)
      expect(redraw.mock.calls.length).toBeLessThan(3600_000 / REPAINT_MAX_GAP_MS + 5)
      f.output(frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 400)
      expect(f.wait(handoff)).toBeUndefined()
    } finally {
      f.dispose()
    }
  })

  it('does not resize the console under an open panel, and asks once it has closed without the editor', async () => {
    const redraw = vi.fn()
    const f = footer({ redraw })
    try {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
      f.output(frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 10)
      const handoff = Date.now()
      vi.setSystemTime(handoff + 10)
      f.output(panel)
      await flush(f)
      expect(f.screen.current).toMatchObject({ kind: 'panel', complete: true })
      for (let second = 0; second < 600; second++) {
        vi.setSystemTime(Date.now() + 1000)
        expect(f.wait(handoff)).toContain('menu, panel or picker')
      }
      expect(redraw).not.toHaveBeenCalled()
      // The panel leaves and only a part of the editor is painted.
      f.output('\x1b[?1049l' + frame('? for sho'))
      await flush(f)
      vi.setSystemTime(Date.now() + PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBeDefined()
      expect(redraw).toHaveBeenCalledTimes(1)
      f.output(frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 400)
      expect(f.wait(handoff)).toBeUndefined()
    } finally {
      f.dispose()
    }
  })

  it('keeps its repaint request for the end of a turn that ran in silence', async () => {
    const redraw = vi.fn()
    const f = footer({ redraw })
    try {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
      f.output(frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 1000)
      const handoff = Date.now()
      vi.setSystemTime(handoff + 10)
      f.output(frame('esc to cancel auto · model · low'))
      await flush(f)
      expect(f.screen.current).toMatchObject({ kind: 'busy', complete: true })
      // The model thinks without output: a running turn is a known state.
      vi.setSystemTime(Date.now() + 20 * PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBe('the console is busy')
      expect(redraw).not.toHaveBeenCalled()
      // The turn ends and the CLI repaints only its footer row: not a proven editor.
      f.output('\x1b[5;1H\x1b[2K? for shortcuts auto · model · low')
      await flush(f)
      expect(f.ready(handoff)).toBe(false)
      vi.setSystemTime(Date.now() + PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBe('its prompt has not come back yet')
      expect(redraw).toHaveBeenCalledTimes(1)
      // The repaint it asked for is the whole screen, the editor included.
      f.output(frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 400)
      expect(f.wait(handoff)).toBeUndefined()
    } finally {
      f.dispose()
    }
  })

  it('requests a fresh composer after a failed turn leaves the busy footer, without admitting a panel', async () => {
    const redraw = vi.fn()
    const f = footer({ redraw })
    try {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
      f.output(frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 1000)
      const handoff = Date.now()
      f.output(frame('esc to cancel auto · model · low'))
      await flush(f)
      vi.setSystemTime(Date.now() + PROMPT_QUIET_MS)
      expect(f.wait(handoff)).toBe('the console is busy')
      expect(redraw).not.toHaveBeenCalled()
      // An authoritative error ends the turn, but is not evidence of a composer.
      expect(f.wait(handoff, false, true)).toBeDefined()
      expect(redraw).toHaveBeenCalledOnce()
      expect(f.ready(handoff)).toBe(false)
      f.output(panel)
      await flush(f)
      vi.setSystemTime(Date.now() + REPAINT_MAX_GAP_MS)
      expect(f.wait(handoff, false, true)).toContain('menu, panel or picker')
      expect(redraw).toHaveBeenCalledOnce()
      f.output('\x1b[?1049l' + frame())
      await flush(f)
      vi.setSystemTime(Date.now() + 400)
      expect(f.wait(handoff, false, true)).toBeUndefined()
    } finally {
      f.dispose()
    }
  })

  it('recognizes Antigravity CLI feedback survey as a panel, offers Skip (0), and clears rawInputDirty on return', async () => {
    const f = footer()
    const session = {
      id: 'agy-survey',
      state: 'running',
      pty: { write: vi.fn(), onData: () => ({ dispose() {} }) },
    } as unknown as PtySession
    const unsubscribe = f.screen.subscribe((facts) => reconcileSessionInputSurface(session, facts))
    try {
      const surveyFrame = "\x1b[H\x1b[2JHow's the CLI experience so far?\r\n[1] Good  [2] Fine  [3] Bad  [0] Skip"
      f.output(surveyFrame)
      await flush(f)
      expect(f.screen.current.kind).toBe('panel')
      expect(f.arrowsNavigate()).toBe(true)
      expect(f.wait(0)).toContain('menu, panel or picker')
      expect(antigravitySurveyDismissKey(f.screen.lines)).toBe('0')

      // A '0' typed into the console to dismiss the survey answers the panel:
      // it is no draft, and the empty composer after it holds nothing either.
      writeCoordinatedInput(session, '0')
      expect(getSessionInputSnapshot(session).rawInputDirty).toBe(false)

      const emptyComposer =
        '\x1b[H\x1b[2Jhistory\r\n────────────\r\n> \r\n────────────\r\n? for shortcuts auto · model · low'
      f.output(emptyComposer)
      await flush(f)
      expect(f.screen.current.kind).toBe('composer')
      expect(getSessionInputSnapshot(session).rawInputDirty).toBe(false)
      vi.useFakeTimers({ now: Date.now() + 400 })
      expect(f.ready(0)).toBe(true)
    } finally {
      unsubscribe()
      clearSessionInputState(session)
      f.dispose()
    }
  })
})
