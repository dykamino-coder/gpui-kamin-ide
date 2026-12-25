import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  catalogCapacity,
  keptSessionLimit,
  nativePortionLimit,
  observedCapacity,
  observeNativeWindow,
  unknownCapacity,
} from './native-capacity'

afterEach(() => vi.useRealTimers())

describe('native model capacity', () => {
  it('uses the effective normal catalog window, not the optional maximum', () => {
    const capacity = catalogCapacity({
      context_window: 500_000,
      effective_context_window_percent: 95,
      max_context_window: 872_000,
    })
    expect(capacity.windowTokens).toBe(475_000)
    expect(capacity.source).toBe('catalog')
    expect(capacity.automaticCompaction).toBe('unproven')
  })

  it.each([
    ['a million tokens', { windowTokens: 1_000_000 }, 500_000],
    ['only a limit of one request', { windowTokens: null, requestInputLimitTokens: 1_048_576 }, 500_000],
    ['a window below the common compaction point', { windowTokens: 258_400 }, 205_517],
    ['nothing known: the common setting', {}, 500_000],
    ['a window that has room for the answer alone', { windowTokens: 10_000 }, 0],
    ['a window too small for the common setting', { windowTokens: 28_000 }, 8_000],
    ['a request limit below the window', { windowTokens: 475_000, requestInputLimitTokens: 300_000 }, 241_379],
  ])('starts and keeps a session well below the compaction point: %s', (_, facts, point) => {
    const capacity = { ...unknownCapacity('command'), ...facts }
    expect(nativePortionLimit(capacity)).toBe(Math.floor(point * 0.5))
    expect(keptSessionLimit(capacity)).toBe(Math.floor(point * 0.8))
  })

  it.each([
    undefined,
    {},
    { context_window: 500_000 },
    { context_window: -1, effective_context_window_percent: 95 },
    { context_window: '500000', effective_context_window_percent: 95 },
    { context_window: 500_000, effective_context_window_percent: 101 },
    { context_window: 500_000, effective_context_window_percent: NaN },
  ])('does not invent capacity from incomplete or invalid metadata: %j', (model) => {
    expect(catalogCapacity(model).windowTokens).toBeNull()
    expect(nativePortionLimit(catalogCapacity(model))).toBe(250_000)
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s keeps runtime observations local to the exact model',
    (engine) => {
      vi.useFakeTimers()
      const model = `large-${engine}`
      observeNativeWindow(engine, model, 1_048_576)
      expect(observedCapacity(engine, model, 'command').windowTokens).toBe(1_048_576)
      expect(observedCapacity(engine, `small-${engine}`, 'command').windowTokens).toBeNull()
      expect(observedCapacity(engine, null, 'command').windowTokens).toBeNull()
      vi.advanceTimersByTime(600_001)
      expect(observedCapacity(engine, model, 'command').windowTokens).toBeNull()
    },
  )

  it('does not borrow another engine window or accept malformed status', () => {
    observeNativeWindow('claude', 'shared-name', 1_000_000)
    expect(observedCapacity('codex', 'shared-name', 'command').windowTokens).toBeNull()
    for (const window of [0, -1, NaN, Infinity, 1.5, '100000']) {
      observeNativeWindow('antigravity', 'invalid-window', window)
      expect(observedCapacity('antigravity', 'invalid-window', 'command').windowTokens).toBeNull()
    }
  })
})
