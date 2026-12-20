import { expect, it, vi } from 'vitest'
import { NativeModeControl } from './native-mode-control'

it.each(['plan', 'acceptEdits', 'auto'])('confirms %s only from a changed native frame', async (target) => {
  const mode = new NativeModeControl(vi.fn(), new AbortController().signal)
  mode.observe('old')
  const result = mode.change(target, new AbortController().signal)
  let finished = false
  void result.then(() => {
    finished = true
  })
  mode.observe('old')
  await Promise.resolve()
  expect(finished).toBe(false)
  mode.observe(target)
  await result
  expect(finished).toBe(true)
})

it('rejects concurrent requests and aborts without claiming a mode change', async () => {
  const abort = new AbortController()
  const mode = new NativeModeControl(vi.fn(), abort.signal)
  const pending = mode.change('plan', new AbortController().signal)
  await expect(mode.change('auto', abort.signal)).rejects.toThrow('Another native')
  abort.abort(new Error('CLI ended'))
  await expect(pending).rejects.toThrow('CLI ended')
})
