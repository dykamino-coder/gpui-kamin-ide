import { afterEach, expect, it, vi } from 'vitest'
import { firstScreenShown, holdUntilFirstScreen, resetFirstScreen } from './first-screen'

afterEach(() => {
  resetFirstScreen()
  vi.useRealTimers()
})

it('a read the first screen does not need is asked once the chat shows its rows', async () => {
  const asked: string[] = []
  const bridge: Record<string, unknown> = {
    listSkills: async () => { asked.push('skills'); return true },
    getDraft: async () => { asked.push('draft'); return 'd' },
  }
  holdUntilFirstScreen(bridge, ['listSkills'])
  const skills = (bridge.listSkills as () => Promise<unknown>)()
  await (bridge.getDraft as () => Promise<unknown>)()
  expect(asked, 'what is not held goes at once').toEqual(['draft'])

  firstScreenShown()
  await expect(skills).resolves.toBe(true)
  expect(asked).toEqual(['draft', 'skills'])
  await (bridge.listSkills as () => Promise<unknown>)()
  expect(asked, 'after the first screen nothing waits').toEqual(['draft', 'skills', 'skills'])
})

it('a page that never draws rows lets the held reads go after a while', async () => {
  vi.useFakeTimers()
  const ask = vi.fn(async () => 'x')
  const bridge: Record<string, unknown> = { listSkills: ask }
  holdUntilFirstScreen(bridge, ['listSkills'], 1500)
  const skills = (bridge.listSkills as () => Promise<unknown>)()
  expect(ask).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1500)
  await expect(skills).resolves.toBe('x')
})
