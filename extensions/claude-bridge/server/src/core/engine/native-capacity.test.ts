import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  catalogCapacity,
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
    expect(nativePortionLimit(capacity)).toBe(455_000)
    expect(nativePortionLimit({ ...capacity, reserveTokens: 0 })).toBe(475_000)
    expect(nativePortionLimit({ ...capacity, requestInputLimitTokens: 300_000 })).toBe(280_000)
    expect(nativePortionLimit({ ...capacity, windowTokens: null, requestInputLimitTokens: 1_048_576 })).toBe(1_028_576)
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
    expect(nativePortionLimit(catalogCapacity(model))).toBeNull()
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
    expect(nativePortionLimit({ ...unknownCapacity('unsupported'), windowTokens: 10_000 })).toBeNull()
    expect(
      nativePortionLimit({ ...unknownCapacity('command'), windowTokens: 100_000, requestInputLimitTokens: -1 }),
    ).toBeNull()
  })
})
