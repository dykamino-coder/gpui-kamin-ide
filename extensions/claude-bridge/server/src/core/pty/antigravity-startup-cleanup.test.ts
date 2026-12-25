import { h } from './antigravity-test-env.test-support'
import { signIn, start } from './antigravity-test-driver.test-support'
import { expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'

it('kills a PTY returned after startup cancellation without registering it', async () => {
  signIn()
  const controller = new AbortController()
  let pty: IPty | undefined
  let kill: ReturnType<typeof vi.spyOn> | undefined
  h.afterSpawn = (spawned) => {
    pty = spawned
    kill = vi.spyOn(spawned, 'kill')
    controller.abort(new Error('startup cancelled'))
  }
  try {
    await expect(start({ signal: controller.signal, prompt: false })).rejects.toThrow('startup cancelled')
    expect(kill).toHaveBeenCalled()
  } finally {
    pty?.kill()
  }
})
