import type { IPty } from 'node-pty'
import { expect, it } from 'vitest'
import { activePtyCount, trackPty } from './active-ptys'

it('counts every spawn once and retains owned handles past logical exit', async () => {
  const before = activePtyCount()
  let exit = () => {}
  const pty = {
    onExit: (listener: () => void) => {
      exit = listener
    },
  } as unknown as IPty
  trackPty(pty)
  trackPty(pty)
  expect(activePtyCount()).toBe(before + 1)
  exit()
  exit()
  expect(activePtyCount()).toBe(before)
  let release = () => {}
  const owned = {} as IPty
  trackPty(
    owned,
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  expect(activePtyCount()).toBe(before + 1)
  release()
  await Promise.resolve()
  expect(activePtyCount()).toBe(before)
})
