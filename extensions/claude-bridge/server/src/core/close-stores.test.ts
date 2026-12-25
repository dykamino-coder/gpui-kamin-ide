import { expect, it, vi } from 'vitest'

const closed = vi.hoisted(() => [] as string[])
vi.mock('./conversation/log-index', () => ({
  LogIndex: {
    closeAll: () => {
      closed.push('indexes')
      throw new Error('disk')
    },
  },
}))
vi.mock('./codex/codex-runtime', () => ({
  shutdownCodexRuntime: async () => {
    closed.push('codex')
    throw new Error('gone')
  },
}))
vi.mock('./stats/database/lifecycle', () => ({ closeDb: async () => closed.push('database') }))

it('closes the log indexes and goes on to the database after a failure', async () => {
  const { closeStores } = await import('./close-stores')
  await closeStores()
  expect(closed).toEqual(['indexes', 'codex', 'database'])
})
