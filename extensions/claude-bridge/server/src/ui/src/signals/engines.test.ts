import { afterEach, expect, it } from 'vitest'
import { engineInventoryState, emptyEngineInventoryMessage } from './engines'

afterEach(() => {
  engineInventoryState.value = 'loading'
})
it('distinguishes loading and failure from a confirmed empty inventory', () => {
  expect(emptyEngineInventoryMessage()).toBe('Loading engines…')
  engineInventoryState.value = 'error'
  expect(emptyEngineInventoryMessage()).toBe('Could not load engines')
  engineInventoryState.value = 'ready'
  expect(emptyEngineInventoryMessage()).toBe('No enabled engines')
})
