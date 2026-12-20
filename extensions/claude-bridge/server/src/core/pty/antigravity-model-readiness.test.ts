import { afterEach, expect, it, vi } from 'vitest'
import { AntigravityModelReadiness } from './antigravity-model-readiness'
import { PromptFooter } from './prompt-footer'
import { antigravityInputGrammar } from './antigravity-permission-mode'

const catalog = vi.hoisted(() => ({ models: null as { id: string; name: string }[] | null, load: vi.fn() }))
vi.mock('./antigravity-catalog', () => ({
  lastAntigravityModels: () => catalog.models,
  loadAntigravityModels: catalog.load,
}))
afterEach(() => {
  vi.restoreAllMocks()
  catalog.models = null
  catalog.load.mockReset()
})

it('retries a cold failure at a bounded rate and accepts the same rendered frame after recovery', async () => {
  let now = 1000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const readiness = new AntigravityModelReadiness()
  const footer = new PromptFooter({
    grammar: antigravityInputGrammar,
  })
  const refresh = vi.fn(() => footer.refresh())
  catalog.load.mockRejectedValueOnce(new Error('cold failure')).mockImplementationOnce(async () => {
    catalog.models = [{ id: 'model-low', name: 'model (Low)' }]
    return catalog.models
  })
  try {
    footer.output('────────────\r\n> input\r\n────────────\r\n? for shortcuts auto · model · low')
    await new Promise((resolve) => setTimeout(resolve, 20))
    readiness.poll(refresh)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(footer.ready(0)).toBe(false)
    for (let i = 0; i < 10; i++) readiness.poll(refresh)
    expect(catalog.load).toHaveBeenCalledTimes(1)
    now += 30_001
    readiness.poll(refresh)
    await new Promise((resolve) => setTimeout(resolve, 0))
    now += 400
    expect(catalog.load).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(footer.ready(0)).toBe(true)
    readiness.poll(refresh)
    expect(refresh).toHaveBeenCalledTimes(1)
  } finally {
    readiness.close()
    footer.dispose()
  }
})

it('uses a previous successful catalog without issuing another command', () => {
  catalog.models = [{ id: 'model-low', name: 'model (Low)' }]
  const readiness = new AntigravityModelReadiness(),
    refresh = vi.fn()
  readiness.poll(refresh)
  readiness.poll(refresh)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(catalog.load).not.toHaveBeenCalled()
  readiness.close()
})

it('shares one failed catalog request and one concrete retry deadline across waiting sessions', async () => {
  vi.useFakeTimers()
  catalog.load.mockRejectedValue(new Error('signed out'))
  const readers = Array.from({ length: 20 }, () => new AntigravityModelReadiness())
  try {
    for (const reader of readers) reader.poll(vi.fn())
    await vi.advanceTimersByTimeAsync(0)
    expect(catalog.load).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
  } finally {
    for (const reader of readers) reader.close()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  }
})
