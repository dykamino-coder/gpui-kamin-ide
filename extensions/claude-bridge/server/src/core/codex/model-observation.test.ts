import { expect, it } from 'vitest'
import { CodexRuntime } from './codex-runtime'
import { CodexHost } from './codex-host'
import { FakeCodexProcess } from './fixtures/fake-process'

const astra = {
  id: 'astra-current',
  model: 'gpt-6.3-astra',
  displayName: 'GPT-6.3 Astra',
  description: '',
  isDefault: true,
  supportedReasoningEfforts: ['low', { reasoningEffort: 'high' }],
}

function fixture(models: (params: { cursor: string | null }) => unknown) {
  const proc = new FakeCodexProcess({
    'model/list': models,
    'account/logout': () => ({}),
    'account/read': () => ({ account: null }),
  })
  const runtime = new CodexRuntime({
    home: '/tmp/bridge-catalog-test',
    env: {},
    startHost: async () => new CodexHost(proc),
  })
  return { proc, runtime }
}

it('shares a paginated catalog across concurrent selectors and preserves the reported Astra name', async () => {
  const { proc, runtime } = fixture(({ cursor }) =>
    cursor
      ? { data: [astra] }
      : { data: [{ ...astra, id: 'older', model: 'gpt-6-astra', isDefault: false }], nextCursor: 'next' },
  )
  try {
    const lists = await Promise.all([
      runtime.models.list(),
      runtime.models.list(),
      runtime.models.recent().then(({ list }) => list),
    ])
    for (const list of lists) {
      expect(list).toMatchObject([
        { model: astra.model, displayName: astra.displayName, reasoningEfforts: ['low', 'high'] },
      ])
    }
    expect(proc.requests('model/list').map((p) => p.cursor)).toEqual([null, 'next'])
    await runtime.models.list()
    expect(proc.requests('model/list')).toHaveLength(4)
  } finally {
    await runtime.close()
  }
})

it('discards the previous account catalog on logout', async () => {
  let data = [astra]
  const { runtime } = fixture(() => ({ data }))
  try {
    await runtime.models.list()
    expect(runtime.models.known(astra.id)?.model).toBe(astra.model)
    data = []
    await runtime.logout()
    expect(runtime.models.known(astra.model)).toBeUndefined()
    expect(await runtime.models.recent().then(({ list }) => list)).toEqual([])
  } finally {
    await runtime.close()
  }
})

it('rejects a stale response after an account update and lets the next read retry', async () => {
  let first = true
  const { proc, runtime } = fixture(() => {
    if (!first) return { data: [] }
    first = false
    proc.notify('account/updated', {})
    return { data: [astra] }
  })
  try {
    await expect(runtime.models.list()).rejects.toThrow('account changed')
    expect(runtime.models.known(astra.id)).toBeUndefined()
    expect(await runtime.models.recent().then(({ list }) => list)).toEqual([])
  } finally {
    await runtime.close()
  }
})

it('retries after a failed shared request without caching the error', async () => {
  let first = true
  const { proc, runtime } = fixture(() => {
    if (!first) return { data: [astra] }
    first = false
    throw new Error('unavailable')
  })
  try {
    const results = await Promise.allSettled([runtime.models.list(), runtime.models.recent().then(({ list }) => list)])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    expect((await runtime.models.list())[0]?.displayName).toBe(astra.displayName)
    expect(proc.requests('model/list')).toHaveLength(2)
  } finally {
    await runtime.close()
  }
})
