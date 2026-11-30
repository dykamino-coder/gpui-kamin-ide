import { beforeEach, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ value: '{}' }))
vi.mock('../config/settings', () => ({
  getSetting: () => store.value,
  setSetting: async (_key: string, value: string) => {
    store.value = value
  },
}))
import { engineEnabled, setEngineEnabled } from './engine-enablement'

beforeEach(() => {
  store.value = '{}'
})

it('defaults runnable engines to enabled and the staged engine to disabled', () => {
  expect(engineEnabled('claude')).toBe(true)
  expect(engineEnabled('codex')).toBe(true)
  expect(engineEnabled('antigravity')).toBe(false)
  store.value = 'invalid json'
  expect(engineEnabled('antigravity')).toBe(false)
})

it('persists independent switches without losing concurrent changes', async () => {
  await Promise.all([
    setEngineEnabled('claude', false),
    setEngineEnabled('codex', false),
    setEngineEnabled('antigravity', true),
  ])
  expect(JSON.parse(store.value)).toEqual({ claude: false, codex: false, antigravity: true })
  expect(engineEnabled('claude')).toBe(false)
  expect(engineEnabled('antigravity')).toBe(true)
})
