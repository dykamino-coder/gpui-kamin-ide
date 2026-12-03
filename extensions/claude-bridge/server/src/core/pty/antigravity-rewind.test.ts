import { describe, expect, it, vi } from 'vitest'
import { AntigravityNavigation } from './antigravity-navigation'
const old = 'ccc16cda-e1a6-43d7-b5b2-1fc161522b24'
const next = 'cb898622-6ba0-4ecc-93f1-58fc13def060'
const foreign = '30af9b66-c0a6-40a8-95d3-85658961ef92'
const paint = (body: string) => `\x1b[H\x1b[2J${body.replaceAll('\n', '\r\n')}`
const picker = (label = '(current)') =>
  paint(`Rewind Conversation\n\n > ${label}\nKeyboard: ↑↓ Navigate enter Select esc Cancel`)
const list = paint('Type to search conversations\n > A conversation\nKeyboard: ↑↓ Navigate enter Select esc Cancel')
const composer = paint('Previous reply\n────────────────────\n> \n────────────────────\n? for shortcuts Auto · model')
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 15))
describe('process-journal navigation lifecycle', () => {
  it('a short viewport picker without its footer stays open beyond the deadline', async () => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.output(composer)
      nav.delivered('short', old)
      nav.output(
        paint('Previous reply\n────────────────────\n> /rewind\n────────────────────\n/rewind Rewind conversation'),
      )
      await tick()
      nav.poll('', Date.now() + 9999)
      expect(finish).not.toHaveBeenCalled()
      nav.output(
        paint(
          'Previous reply\n────────────────────\n>\n────────────────────\nRewind Conversation\n\n> (current)\n[3-3 of 3 items]',
        ),
      )
      await tick()
      nav.poll('', Date.now() + 9999)
      expect(finish).not.toHaveBeenCalled()
      nav.output(composer)
      await tick()
      nav.poll('', Date.now() + 5010)
      expect(finish).toHaveBeenCalledExactlyOnceWith('short', 'unconfirmed', old, old, true)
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
        await tick()
        nav.poll('', Date.now() + 4900)
        expect(finish).not.toHaveBeenCalled()
        expect(progress).toHaveBeenCalledWith('r', false)
        nav.poll('', Date.now() + 5010)
        nav.poll('', Date.now() + 9999)
        expect(finish).toHaveBeenCalledExactlyOnceWith('r', 'unconfirmed', old, old, true)
        expect(nav.occupied).toBe(false)
        nav.delivered('next', old)
        await tick()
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
        await tick()
        expect(started).not.toHaveBeenCalled()
        expect(finish).toHaveBeenCalledWith('foreign-picker', 'busy', old, old, true)
        nav.output(composer)
        nav.delivered('owner', old)
        nav.output(kind === 'rewind' ? picker('[BUG]') : list)
        await tick()
        nav.delivered('second', old)
        await tick()
        expect(finish).toHaveBeenLastCalledWith('second', 'busy', old, old, true)
        nav.confirm({ from: foreign, to: next })
        nav.poll('', Date.now() + 86_400_000)
        expect(nav.occupied).toBe(true)
        nav.confirm({ from: old, to: kind === 'rewind' ? old : next })
        nav.poll('')
        expect(nav.occupied).toBe(true)
        nav.output(composer)
        await tick()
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
  it('root exit allows text, retains ownership, and accepts only a transition after delivery', async () => {
    const finish = vi.fn(),
      progress = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish, progress)
    try {
      nav.delivered('root', old)
      nav.output(picker())
      nav.output(composer)
      await tick()
      nav.rootExited()
      expect(progress).toHaveBeenLastCalledWith('root', true)
      nav.confirm({ from: old, to: next })
      nav.poll('', Date.now() + 86_400_000)
      expect(finish).not.toHaveBeenCalled()
      nav.delivered('busy', old)
      await tick()
      expect(finish).toHaveBeenCalledWith('busy', 'busy', old, old, true)
      nav.textDelivered()
      expect(progress).toHaveBeenLastCalledWith('root', false)
      nav.confirm({ from: old, to: next })
      nav.poll('')
      expect(finish).toHaveBeenLastCalledWith('root', 'new-conversation', old, next, true)
      expect(nav.occupied).toBe(false)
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
      await tick()
      nav.confirm({ from: old, to: old })
      expect(() => nav.poll('')).toThrow('interrupted publication')
      expect(nav.occupied).toBe(true)
      nav.confirm({ from: old, to: next })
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
        await tick()
        nav.delivered('resume', old, mode === 'target' ? next : undefined)
        await tick()
        nav.confirm({ from: old, to: old })
        nav.poll('', Date.now() + 86_400_000)
        expect(finish).not.toHaveBeenCalled()
        if (mode !== 'target') {
          nav.output(list)
          await tick()
          nav.poll('', Date.now() + 86_400_000)
          expect(finish).not.toHaveBeenCalled()
        }
        nav.output(
          paint('Returned reply\n────────────────────\n> \n────────────────────\n? for shortcuts Auto · model'),
        )
        await tick()
        const transitioned = mode === 'target' || mode === 'list-other'
        if (transitioned) nav.confirm({ from: old, to: next })
        nav.poll('', Date.now() + 5010)
        expect(finish).toHaveBeenCalledExactlyOnceWith(
          'resume',
          transitioned ? 'new-conversation' : 'unconfirmed',
          old,
          transitioned ? next : old,
          mode !== 'target',
        )
      } finally {
        nav.dispose()
      }
    },
  )
  it('a late event cannot settle the next request', async () => {
    const finish = vi.fn()
    const nav = new AntigravityNavigation('rewind', vi.fn(), finish)
    try {
      nav.delivered('first', old)
      nav.output(picker())
      nav.output(composer)
      await tick()
      nav.poll('', Date.now() + 5010)
      nav.delivered('second', next)
      nav.output(picker())
      await tick()
      nav.confirm({ from: old, to: old })
      nav.poll('', Date.now() + 9999)
      expect(finish).toHaveBeenCalledTimes(1)
    } finally {
      nav.dispose()
    }
  })
})
