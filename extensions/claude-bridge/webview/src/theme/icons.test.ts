// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

it('asks for the icons before the first button needs them', async () => {
  const load = vi.fn(async () => [])
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load } })
  await import('./icons')
  expect(load).toHaveBeenCalledWith(expect.stringContaining('KBridge Icons'))
})
