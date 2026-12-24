import { expect, it, vi } from 'vitest'

const warnLog = vi.hoisted(() => vi.fn())
vi.mock('../logging', () => ({ warnLog }))
import { interruptCodexInput } from './codex-local-status'

it('logs a stop that ChatGPT refused', async () => {
  const idle = vi.fn()
  expect(interruptCodexInput('\x1b', () => Promise.reject(new Error('no such turn')), idle)).toBe(true)
  expect(idle).toHaveBeenCalledOnce()
  await vi.waitFor(() =>
    expect(warnLog).toHaveBeenCalledWith('Interrupting ChatGPT failed', { err: 'Error: no such turn' }),
  )
})
