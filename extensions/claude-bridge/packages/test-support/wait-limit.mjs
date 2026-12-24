// `vi.waitFor` takes its limit from each call only; the configuration has none.
import { vi } from 'vitest'
import { POLL_LIMIT_MS } from './hang-guards.mjs'

const waitFor = vi.waitFor
vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === 'number' ? options : { timeout: POLL_LIMIT_MS, ...options })
