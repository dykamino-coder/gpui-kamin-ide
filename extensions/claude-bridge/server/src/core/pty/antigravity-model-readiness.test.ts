import { afterEach, expect, it, vi } from 'vitest'
import { AntigravityModelReadiness } from './antigravity-model-readiness'
import { PromptFooter } from './prompt-footer'
import { antigravityPromptFooter } from './antigravity-permission-mode'
import { AGY_KEYS_ELSEWHERE, AGY_KEYS_NAVIGATE, AGY_PROMPT_READY } from '../engine/engines'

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
    prompt: AGY_PROMPT_READY,
    elsewhere: AGY_KEYS_ELSEWHERE,
    navigation: AGY_KEYS_NAVIGATE,
    frame: antigravityPromptFooter,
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
})
