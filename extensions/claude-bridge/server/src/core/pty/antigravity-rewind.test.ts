import { describe, expect, it, vi } from 'vitest'
import { RenderedNavigation as AntigravityNavigation } from './testing/rendered-navigation'
import { TerminalInputScreen } from './terminal-input-screen'
import { antigravityInputGrammar } from './antigravity-permission-mode'
vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<object>()),
  lastAntigravityModels: () => [{ id: 'model-low', name: 'model (Low)' }],
}))
const old = 'ccc16cda-e1a6-43d7-b5b2-1fc161522b24'
const next = 'cb898622-6ba0-4ecc-93f1-58fc13def060'
const foreign = '30af9b66-c0a6-40a8-95d3-85658961ef92'
const paint = (body: string) => `\x1b[H\x1b[2J${body.replaceAll('\n', '\r\n')}`
const picker = (label = '(current)') =>
  '\x1b[?1049h' + paint(`Rewind Conversation\n\n > ${label}\nKeyboard: ↑↓ Navigate enter Select esc Cancel`)
const list =
  '\x1b[?1049h' +
  paint('Type to search conversations\n > A conversation\nKeyboard: ↑↓ Navigate enter Select esc Cancel')
const composer =
  '\x1b[?1049l' +
  paint('Previous reply\n────────────────────\n> \n────────────────────\n? for shortcuts auto · model · low') +
  '\x1b[2A\r\x1b[2C'
describe('process-journal navigation lifecycle', () => {
  it.each(['rewind', 'resume'] as const)('%s refuses a selection already owned before Enter', async (kind) => {
    const screen = new TerminalInputScreen(antigravityInputGrammar)
    const finish = vi.fn()
    const nav = new AntigravityNavigation(kind, vi.fn(), finish, vi.fn(), screen)
    try {
      screen.output(kind === 'rewind' ? picker('foreign') : list)
      await nav.flush()
      const boundary = { ...screen.current }
      screen.output(composer)
      await nav.flush()
      nav.delivered('other', old, undefined, boundary)
      expect(finish).toHaveBeenCalledExactlyOnceWith('other', 'busy', old, old, true)
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
      screen.dispose()
    }
  })
  it.each(['rewind', 'resume'] as const)('%s owns a picker painted before its delivery callback', async (kind) => {
    const screen = new TerminalInputScreen(antigravityInputGrammar)
    const finish = vi.fn()
    const nav = new AntigravityNavigation(kind, vi.fn(), finish, vi.fn(), screen)
    try {
      screen.output(composer)
      await nav.flush()
      const boundary = { ...screen.current }
      // Enter reaches the process before the transport's delivery callback.
      screen.output(kind === 'rewind' ? picker('[BUG] (current)') : list)
      await nav.flush()
      nav.delivered('owner', old, undefined, boundary)
      expect(finish).not.toHaveBeenCalled()
      expect(nav.occupied).toBe(true)
      screen.output(composer)
      await nav.flush()
      nav.poll('quiet', Date.now() + 6000)
      nav.poll('quiet', Date.now() + 7000)
      expect(finish).toHaveBeenCalledExactlyOnceWith('owner', 'unchanged', old, old, true)
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
      screen.dispose()
    }
  })
  it.each(['rewind', 'resume'] as const)('bounds a closed %s with an incomplete composer', async (kind) => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation(kind, vi.fn(), finish)
    try {
      nav.delivered('owner', old)
      nav.output(picker())
      await nav.flush()
      nav.output('\x1b[?1049l' + paint('────\n> \n────\n? for shortcuts au'))
      await nav.flush()
      nav.poll('partial', Date.now() + 600000)
      nav.poll('partial', Date.now() + 600100)
      expect(finish).toHaveBeenCalledExactlyOnceWith('owner', 'unconfirmed', old, old, true)
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
    }
  })
  it.each(['rewind', 'resume'] as const)('bounds an open %s picker', async (kind) => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation(kind, vi.fn(), finish)
    try {
      nav.delivered('long', old)
      nav.output(kind === 'rewind' ? picker() : list)
      await nav.flush()
      nav.poll('partial', Date.now() + 120010, false)
      nav.poll('partial', Date.now() + 130000, false)
      expect(finish).toHaveBeenCalledExactlyOnceWith('long', 'unconfirmed', old, old, true)
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
    }
  })
  it.each(['rewind', 'resume'] as const)('latches composer return before a fast busy %s frame', async (kind) => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation(kind, vi.fn(), finish)
    try {
      nav.delivered('fast', old)
      nav.output(kind === 'rewind' ? picker() : list)
      nav.output(composer)
      await nav.flush()
      nav.output(
        paint('Previous reply\n────────────────────\n> \n────────────────────\nesc to cancel auto · model · low'),
      )
      await nav.flush()
      nav.confirm({ requestId: 'fast', from: old, to: next })
      nav.poll('complete', Date.now() + 120010)
      nav.poll('complete', Date.now() + 130000)
      expect(finish).toHaveBeenCalledExactlyOnceWith('fast', 'new-conversation', old, next, true)
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
    }
  })
  it.each(['rewind', 'resume'] as const)('history phrases never own a %s picker', async (kind) => {
    const started = vi.fn(),
      finish = vi.fn()
    const nav = new AntigravityNavigation(kind, started, finish)
    try {
      nav.output(
        paint(
          'Rewind Conversation\nType to search conversations\n(current)\n[BUG]\nKeyboard: ↑↓ Navigate enter Select esc Cancel',
        ),
      )
      nav.delivered('owner', old)
      await nav.flush()
      expect(nav.occupied).toBe(true)
      expect(started).toHaveBeenCalledExactlyOnceWith('owner', old, undefined)
      expect(finish).not.toHaveBeenCalled()
      nav.confirm({ requestId: 'previous', from: old, to: next }) // previous request's late journal
      nav.output((kind === 'rewind' ? picker('[BUG] (current)') : list) + composer)
      await nav.flush()
      expect(started).toHaveBeenCalledExactlyOnceWith('owner', old, undefined)
      nav.poll('', Date.now() + 5010)
      expect(finish).toHaveBeenCalledExactlyOnceWith('owner', 'unchanged', old, old, true)
    } finally {
      nav.dispose()
    }
  })
  it.each(['unopened', 'open', 'partial-source', 'changing-source', 'root-awaiting-text'])(
    'bounds %s even without a quiet drained source',
    async (state) => {
      const finish = vi.fn()
      const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
      try {
        nav.delivered('owner', old)
        if (state !== 'unopened') nav.output(picker())
        if (state !== 'open' && state !== 'unopened') nav.output(composer)
        await nav.flush()
        if (state === 'root-awaiting-text') nav.rootExited()
        nav.poll('before', Date.now() + 1000, false)
        nav.poll('after', Date.now() + 120010, false)
        nav.poll('again', Date.now() + 130000, false)
        expect(finish).toHaveBeenCalledExactlyOnceWith('owner', 'unconfirmed', old, old, state !== 'unopened')
        // A still-visible picker remains foreign to the following request.
        nav.output(composer)
        await nav.flush()
        expect(nav.occupied).toBe(false)
        nav.delivered('next', old)
        await nav.flush()
        expect(nav.occupied).toBe(true)
      } finally {
        nav.dispose()
      }
    },
  )
  it('a picker drawn above the model footer is owned, and Escape settles it in seconds', async () => {
    // Live 10.12 (agy on a Claude model): the picker sits under the composer
    // and the mode/model footer stays below its key row. It was not seen as a
    // panel, so a closed picker waited for the 2-minute deadline.
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.output(composer)
      await nav.flush()
      nav.delivered('live', old)
      nav.output(
        paint(
          'Previous reply\n────────────────────\n>\n────────────────────\nRewind Conversation\n\n' +
            '  Reply with exactly: NQ3\n    (49m ago)\n\n> (current)\n  [16-18 of 18 items]\n\n' +
            'Keyboard: ↑/↓ Navigate  enter Select  esc Cancel\n\n          auto · model · low',
        ),
      )
      await nav.flush()
      nav.output(composer)
      await nav.flush()
      nav.poll('quiet', Date.now() + 6000)
      nav.poll('quiet', Date.now() + 7000)
      expect(finish).toHaveBeenCalledExactlyOnceWith('live', 'unchanged', old, old, true)
    } finally {
      nav.dispose()
    }
  })
  it('a short viewport picker without its footer stays open beyond the deadline', async () => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.output(composer)
      nav.delivered('short', old)
      nav.output(
        paint('Previous reply\n────────────────────\n> /rewind\n────────────────────\n/rewind Rewind conversation'),
      )
      await nav.flush()
      nav.poll('', Date.now() + 9999)
      expect(finish).not.toHaveBeenCalled()
      nav.output(
        '\x1b[?1049h' +
          paint(
            'Previous reply\n────────────────────\n>\n────────────────────\nRewind Conversation\n\n> (current)\n[3-3 of 3 items]',
          ),
      )
      await nav.flush()
      nav.poll('', Date.now() + 9999)
      expect(finish).not.toHaveBeenCalled()
      nav.output(composer)
      await nav.flush()
      nav.poll('', Date.now() + 5010)
      expect(finish).toHaveBeenCalledExactlyOnceWith('short', 'unchanged', old, old, true)
    } finally {
      nav.dispose()
    }
  })
  it.each(['(current)', '[BUG]', 'Message (current)', '↑\r', 'cancel', 'reload'])(
    '%s never supplies an outcome',
    async (label) => {
      const finish = vi.fn(),
        progress = vi.fn()
      const nav = new AntigravityNavigation('rewind', vi.fn(), finish, progress)
      try {
        nav.delivered('r', old)
        nav.output(picker(label))
        nav.output(composer) // fast open/close in one event-loop turn; no keys observed
        await nav.flush()
        nav.poll('', Date.now() + 4900)
        expect(finish).not.toHaveBeenCalled()
        expect(progress).toHaveBeenCalledWith('r', false)
        nav.poll('', Date.now() + 5010)
        nav.poll('', Date.now() + 9999)
        expect(finish).toHaveBeenCalledExactlyOnceWith('r', 'unchanged', old, old, true)
        expect(nav.occupied).toBe(false)
        nav.delivered('next', old)
        await nav.flush()
        expect(nav.occupied).toBe(true)
      } finally {
        nav.dispose()
      }
    },
  )
  it.each(['rewind', 'resume'] as const)(
    'a foreign %s picker and another request cannot steal its owner',
    async (kind) => {
      const started = vi.fn(),
        finish = vi.fn()
      const nav = new AntigravityNavigation(kind, started, finish)
      try {
        nav.output(kind === 'rewind' ? picker() : list)
        nav.delivered('foreign-picker', old)
        await nav.flush()
        expect(started).toHaveBeenCalledExactlyOnceWith('foreign-picker', old, undefined)
        expect(finish).toHaveBeenCalledWith('foreign-picker', 'busy', old, old, true)
        nav.output(composer)
        nav.delivered('owner', old)
        nav.output(kind === 'rewind' ? picker('[BUG]') : list)
        await nav.flush()
        nav.delivered('second', old)
        await nav.flush()
        expect(finish).toHaveBeenLastCalledWith('second', 'busy', old, old, true)
        nav.confirm({ requestId: 'owner', from: foreign, to: next })
        nav.poll('', Date.now() + 9999)
        expect(nav.occupied).toBe(true)
        nav.confirm({ requestId: 'owner', from: old, to: kind === 'rewind' ? old : next })
        nav.poll('')
        expect(nav.occupied).toBe(true)
        nav.output(composer)
        await nav.flush()
        nav.poll('')
        expect(finish).toHaveBeenLastCalledWith(
          'owner',
          kind === 'rewind' ? 'applied' : 'new-conversation',
          old,
          kind === 'rewind' ? old : next,
          true,
        )
      } finally {
        nav.dispose()
      }
    },
  )
  it('root exit publishes the cleared-history outcome autonomously without a following message', async () => {
    const finish = vi.fn(),
      progress = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish, progress)
    try {
      nav.delivered('root', old)
      nav.output(picker())
      nav.output(composer)
      await nav.flush()
      nav.rootExited()
      expect(progress).toHaveBeenLastCalledWith('root', true)
      nav.poll('', Date.now() + 10000)
      expect(finish).toHaveBeenCalledExactlyOnceWith('root', 'history-cleared', old, old, true)
      expect(nav.occupied).toBe(false)
      nav.poll('', Date.now() + 20000)
      expect(finish).toHaveBeenCalledTimes(1)
    } finally {
      nav.dispose()
    }
  })
  // One late read of the process log carries both the root exit and the new
  // root's proof; the composer between them was never parsed on its own.
  it.each(['exit first', 'proof first'])('settles a new root read late in one poll (%s)', async (order) => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.delivered('late', old)
      nav.output(picker())
      await nav.flush()
      nav.output(composer + '\x1b[J\r\nesc to cancel\r\n')
      await nav.flush()
      const proof = () => nav.confirm({ requestId: 'late', from: old, to: next })
      if (order === 'proof first') proof()
      nav.rootExited()
      if (order === 'exit first') proof()
      nav.poll('late', Date.now() + 100)
      expect(finish).toHaveBeenCalledExactlyOnceWith('late', 'new-conversation', old, next, true)
    } finally {
      nav.dispose()
    }
  })
  it.each(['pointer', 'receipt', 'delivery'])('latches outcome before a failed %s publication', async () => {
    const published: unknown[][] = []
    let fail = true
    const nav = new AntigravityNavigation('rewind', vi.fn(), (...args) => {
      published.push(args)
      if (fail) throw new Error('interrupted publication')
    })
    try {
      nav.delivered('r', old)
      nav.output(picker())
      nav.output(composer)
      await nav.flush()
      nav.confirm({ requestId: 'r', from: old, to: old })
      expect(() => nav.poll('')).toThrow('interrupted publication')
      expect(nav.occupied).toBe(true)
      nav.confirm({ requestId: 'r', from: old, to: next })
      fail = false
      nav.poll('', Date.now() + 9999)
      nav.poll('')
      expect(published).toEqual([
        ['r', 'applied', old, old, true],
        ['r', 'applied', old, old, true],
      ])
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
    }
  })
  it.each(['target', 'list-other', 'list-current', 'list-cancel'])(
    'resume %s requires a fresh return or target event',
    async (mode) => {
      const finish = vi.fn()
      const nav = new AntigravityNavigation('resume', vi.fn(), finish)
      try {
        nav.output(composer)
        await nav.flush()
        nav.delivered('resume', old, mode === 'target' ? next : undefined)
        await nav.flush()
        nav.confirm({ requestId: 'resume', from: old, to: old })
        nav.poll('', Date.now() + 9999)
        expect(finish).not.toHaveBeenCalled()
        if (mode !== 'target') {
          nav.output(list)
          await nav.flush()
          nav.poll('', Date.now() + 9999)
          expect(finish).not.toHaveBeenCalled()
        }
        nav.output(
          '\x1b[?1049l' +
            paint(
              'Returned reply\n────────────────────\n> \n────────────────────\n? for shortcuts auto · model · low',
            ) +
            '\x1b[2A\r\x1b[2C',
        )
        await nav.flush()
        const transitioned = mode === 'target' || mode === 'list-other'
        if (transitioned) nav.confirm({ requestId: 'resume', from: old, to: next })
        nav.poll('', Date.now() + 5010)
        expect(finish).toHaveBeenCalledExactlyOnceWith(
          'resume',
          transitioned ? 'new-conversation' : 'unchanged',
          old,
          transitioned ? next : old,
          mode !== 'target',
        )
      } finally {
        nav.dispose()
      }
    },
  )
  it('reserves the journal synchronously before parsing a fast picker and ignores duplicate delivery', async () => {
    const started = vi.fn(),
      finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', started, finish)
    try {
      nav.delivered('first', old)
      expect(started).toHaveBeenCalledExactlyOnceWith('first', old, undefined)
      nav.delivered('second', old)
      expect(started).toHaveBeenCalledTimes(1)
      expect(finish).toHaveBeenCalledExactlyOnceWith('second', 'busy', old, old, true)
      nav.output(picker() + composer)
      await nav.flush()
      nav.confirm({ requestId: 'first', from: old, to: old })
      nav.poll('')
      expect(finish).toHaveBeenLastCalledWith('first', 'applied', old, old, true)
    } finally {
      nav.dispose()
    }
  })
  it('settles a first rewind without a native UUID when the CLI returns to input', async () => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.delivered('first-command', '')
      nav.output(composer)
      await nav.flush()
      nav.poll('', Date.now() + 5010)
      expect(finish).toHaveBeenCalledExactlyOnceWith('first-command', 'unconfirmed', '', '', false)
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
    }
  })
  it('a late event cannot settle the next request', async () => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.delivered('first', old)
      nav.output(picker())
      nav.output(composer)
      await nav.flush()
      nav.poll('', Date.now() + 5010)
      nav.delivered('second', old)
      nav.output(picker())
      await nav.flush()
      nav.confirm({ requestId: 'first', from: old, to: old })
      nav.output(composer)
      await nav.flush()
      nav.poll('', Date.now() + 4900)
      expect(finish).toHaveBeenCalledTimes(1)
      nav.confirm({ requestId: 'second', from: old, to: old })
      nav.poll('')
      expect(finish).toHaveBeenLastCalledWith('second', 'applied', old, old, true)
      nav.poll('', Date.now() + 9999)
      expect(finish).toHaveBeenCalledTimes(2)
    } finally {
      nav.dispose()
    }
  })
  it('does not close a request on a partial footer', async () => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.delivered('owned', old)
      nav.output(picker())
      nav.output(
        '\x1b[?1049l\x1b[H\x1b[2Jhistory\r\n────────────\r\n> input\r\n────────────\r\n? for shortcuts auto · model · low' +
          '\x1b[2K\r? for shortcuts au\x1b[2A\r\x1b[3C',
      )
      await nav.flush()
      nav.poll('', Date.now() + 5010)
      expect(finish).not.toHaveBeenCalled()
      nav.output(composer)
      await nav.flush()
      nav.poll('', Date.now() + 5010)
      expect(finish).toHaveBeenCalledExactlyOnceWith('owned', 'unchanged', old, old, true)
      expect(nav.occupied).toBe(false)
    } finally {
      nav.dispose()
    }
  })
  it.each(['applied', 'new-conversation', 'unchanged'] as const)(
    'publishes %s once after the picker closes with its cursor in the footer',
    async (outcome) => {
      const finish = vi.fn()
      const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
      try {
        nav.delivered('owned', old)
        nav.output(picker())
        await nav.flush()
        nav.output(
          '\x1b[?1049l\x1b[H\x1b[2Jhistory\r\n────────────\r\n> input\r\n────────────\r\n? for shortcuts auto · model · low',
        )
        await nav.flush()
        if (outcome !== 'unchanged')
          nav.confirm({ requestId: 'owned', from: old, to: outcome === 'applied' ? old : next })
        nav.poll('', Date.now() + 5010)
        nav.poll('', Date.now() + 10010)
        expect(finish).toHaveBeenCalledExactlyOnceWith(
          'owned',
          outcome,
          old,
          outcome === 'new-conversation' ? next : old,
          true,
        )
        expect(nav.occupied).toBe(false)
        nav.delivered('following', old)
        expect(nav.occupied).toBe(true)
        expect(finish).toHaveBeenCalledTimes(1)
      } finally {
        nav.dispose()
      }
    },
  )
})
