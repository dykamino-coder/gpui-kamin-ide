import { afterEach, expect, it, vi } from 'vitest'
import { snapshot } from '../../test-fixtures/engine-snapshots.test-support'
import { api } from '../services/api-client'
import {
  dashboardEngines,
  emptyEngineInventoryMessage,
  engineInventoryState,
  readEnginesOnce,
  refreshEngineSnapshots,
} from './engines'

const getEngines = vi.spyOn(api, 'getEngines')

afterEach(() => {
  engineInventoryState.value = 'loading'
  dashboardEngines.value = []
  getEngines.mockReset()
})
it('distinguishes loading and failure from a confirmed empty inventory', () => {
  expect(emptyEngineInventoryMessage()).toBe('Loading engines…')
  engineInventoryState.value = 'error'
  expect(emptyEngineInventoryMessage()).toBe('Could not load engines')
  engineInventoryState.value = 'ready'
  expect(emptyEngineInventoryMessage()).toBe('No enabled engines')
})

it('gives the engines, once, to a page that only names and colors them', async () => {
  const engine = snapshot('claude')
  getEngines
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ engines: [engine], observedAt: engine.observedAt } as never)
  readEnginesOnce()
  readEnginesOnce() // a second list while the first request runs
  await refreshEngineSnapshots().catch(() => {})
  expect(getEngines).toHaveBeenCalledTimes(1)
  readEnginesOnce() // the next list asks again, and that is enough
  await vi.waitFor(() => expect(dashboardEngines.value).toMatchObject([{ id: engine.id, color: engine.color }]))
  readEnginesOnce()
  expect(getEngines).toHaveBeenCalledTimes(2)
})
