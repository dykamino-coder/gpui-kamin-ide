import { expect, it, vi } from 'vitest'
import { antigravityCardDriver } from './card-drivers'

const fixture = vi.hoisted(() => {
  const old = { at: 1, observedAt: '2026-12-03T00:00:00.000Z', models: [{ id: 'old', name: 'Old' }] }
  return { catalog: old, old, usage: vi.fn(async () => null), defaultModel: { id: 'old', observedAt: old.observedAt } }
})
vi.mock('../pty/antigravity-catalog', () => ({
  antigravityModelObservation: () => fixture.catalog,
  lastAntigravityModels: () => fixture.catalog.models,
  cachedAntigravityModels: () => fixture.catalog.models,
  loadAntigravityModels: async () => fixture.catalog.models,
  loadAntigravityModelObservation: async () => fixture.catalog,
}))
vi.mock('../pty/antigravity-home', () => ({
  antigravityAccount: () => ({ loggedIn: true, error: null }),
  antigravityAccountObservedAt: () => fixture.old.observedAt,
}))
vi.mock('../pty/antigravity-default-model', () => ({
  antigravityDefaultModel: () => fixture.defaultModel,
  loadAntigravityDefaultModel: async () => fixture.defaultModel.id,
}))
vi.mock('../pty/antigravity-usage', () => ({
  loadAntigravityUsage: fixture.usage,
  lastAntigravityUsage: () => null,
  lastAntigravityBuckets: () => null,
}))
vi.mock('../config/settings', () => ({ injectProxyEnv: vi.fn() }))

it('keeps the actual cached catalog observation when usage finishes later', async () => {
  fixture.usage.mockImplementationOnce(async () => {
    fixture.catalog = {
      at: 2,
      observedAt: '2026-12-03T00:01:00.000Z',
      models: [
        { id: 'new', name: 'New' },
        { id: 'other', name: 'Other' },
      ],
    }
    return null
  })
  const first = await antigravityCardDriver.details(false)
  expect(first.models).toBe(1)
  expect(first.observedAt?.models).toBe(fixture.old.observedAt)
  const cached = await antigravityCardDriver.details(false)
  expect(cached.models).toBe(2)
  expect(cached.observedAt?.models).toBe(fixture.catalog.observedAt)
  expect(cached.observedAt?.defaultModel).toBe(fixture.old.observedAt)
  const again = await antigravityCardDriver.details(false)
  expect(again.observedAt?.models).toBe(cached.observedAt?.models)
})
