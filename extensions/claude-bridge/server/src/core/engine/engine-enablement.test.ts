import { beforeEach, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ value: '{}' }))
vi.mock('../config/settings', () => ({
  primeSettingsCache: async () => {},
  getSetting: () => store.value,
  setSetting: async (_key: string, value: string) => {
    store.value = value
  },
}))
import { engineEnabled, LastEnabledEngineError, setEngineEnabled } from './engine-enablement'

beforeEach(() => {
  store.value = '{}'
})

it('defaults verified engines to enabled and Antigravity, awaiting live verification, to disabled', () => {
  expect(engineEnabled('claude')).toBe(true)
  expect(engineEnabled('codex')).toBe(true)
  expect(engineEnabled('antigravity')).toBe(false)
  store.value = 'invalid json'
  expect(engineEnabled('antigravity')).toBe(false)
})

it('writes only the changed preference and keeps other engines on registry defaults', async () => {
  await setEngineEnabled('claude', false)
  expect(JSON.parse(store.value)).toEqual({ claude: false })
  expect(engineEnabled('codex')).toBe(true)
  expect(engineEnabled('antigravity')).toBe(false)
  vi.resetModules()
  const restarted = await import('./engine-enablement')
  expect(restarted.engineEnabled('claude')).toBe(false)
  expect(restarted.engineEnabled('codex')).toBe(true)
})

it('persists independent switches without losing concurrent changes', async () => {
  await Promise.all([setEngineEnabled('claude', false), setEngineEnabled('antigravity', true)])
  expect(JSON.parse(store.value)).toEqual({ claude: false, antigravity: true })
  expect(engineEnabled('claude')).toBe(false)
  expect(engineEnabled('antigravity')).toBe(true)
})

it('rejects disabling the last runnable engine, including concurrent writes, and recovers the queue', async () => {
  const outcomes = await Promise.allSettled([setEngineEnabled('claude', false), setEngineEnabled('codex', false)])
  expect(outcomes[0].status).toBe('fulfilled')
  expect(outcomes[1]).toMatchObject({ status: 'rejected', reason: expect.any(LastEnabledEngineError) })
  expect(JSON.parse(store.value)).toEqual({ claude: false })
  // Antigravity is runnable but off by default, so it does not keep the server usable.
  await expect(setEngineEnabled('codex', false)).rejects.toThrow('Cannot disable ChatGPT: at least one runnable engine')
  expect(engineEnabled('codex')).toBe(true)
  await setEngineEnabled('claude', true)
  await setEngineEnabled('codex', false)
  expect(engineEnabled('codex')).toBe(false)
  await setEngineEnabled('antigravity', true)
  await setEngineEnabled('claude', false)
  expect(engineEnabled('antigravity')).toBe(true)
})
