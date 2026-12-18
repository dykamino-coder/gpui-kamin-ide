import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixture } from './navigation.fixture'
import { installNavigationFiles } from './navigation-files.fixture'
import { JsonRpcError } from './jsonrpc'

beforeEach(installNavigationFiles)
afterEach(() => vi.restoreAllMocks())
describe('native turn navigation', () => {
  it('says a chat with no turns has nothing to return to', async () => {
    const { navigation } = fixture(0)
    expect(await navigation.run('', 'list')).toMatchObject({
      detail: 'This chat has no turns yet: send a message first.',
      choices: [],
    })
  })
  it.each(
    Array.from({ length: 6 }, (_, i) => i + 1).flatMap((count) =>
      Array.from({ length: 4 }, (_, steers) =>
        Array.from({ length: count }, (_, target) => ({ count, steers, target })),
      ).flat(),
    ),
  )(
    'removes whole turns and preserves the original (count=$count, steers=$steers, target=$target)',
    async ({ count, steers, target }) => {
      const f = fixture(count, steers)
      const command = await f.choose(count - target - 1)
      const result = await f.navigation.run(command, 'operation')
      expect(f.api.revert).toHaveBeenCalledExactlyOnceWith(`t${target}`)
      expect(f.api.historyTurn.mock.calls.every((call) => /^t\d+$/.test(call[0]))).toBe(true)
      expect(result.restore?.draft).toEqual({ text: `original ${target}-0\n────\n(current)`, attachments: [] })
      expect(Object.keys(f.store.state.sources)).toHaveLength(target * (steers + 1))
      expect(f.navigation.blocked).toBe(false)
      expect(f.hooks.apply).toHaveBeenCalledTimes(1)
      expect(f.release).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['busy', 'changed head', 'changed first item'])('refuses %s before any mutation', async (reason) => {
    const f = fixture()
    const command = await f.choose(0)
    if (reason === 'busy') f.hooks.busy.mockReturnValue(true)
    if (reason === 'changed head') f.setTurns([{ id: 'new', status: 'completed' }])
    if (reason === 'changed first item')
      f.api.historyTurn.mockResolvedValue({
        id: 't3',
        items: [{ type: 'userMessage', id: 'foreign', clientId: 's3-0' }],
      })
    await f.navigation.run(command, 'operation')
    expect(f.api.revert).not.toHaveBeenCalled()
    expect(f.hooks.apply).not.toHaveBeenCalled()
    expect(f.navigation.blocked).toBe(false)
  })

  it('preserves immutable client attachment references without reading client paths on the server', async () => {
    const f = fixture(1, 0)
    const draft = {
      text: 'client attachment',
      attachments: [{ path: '/client-only/bridge-upload/payload/file.png', name: 'file.png', ext: 'png' }],
    }
    f.store.update((state) => {
      state.sources['s0-0'] = { ...state.sources['s0-0']!, draft }
    })
    const read = vi.spyOn(fs, 'readFileSync')
    const command = await f.choose(0)
    expect((await f.navigation.run(command, 'return')).restore?.draft).toEqual(draft)
    expect(read.mock.calls.some(([file]) => String(file).startsWith('/client-only/'))).toBe(false)
  })

  it.each(['restore', 'keep', 'send other'])(
    'closes a restoration offer once across windows and restart (%s)',
    async (outcome) => {
      const f = fixture(2, 0)
      await f.navigation.run(await f.choose(0), 'operation')
      const a = f.open()
      expect((await a.run('claim operation window-a', 'claim-a')).restoreGrant?.draft.text).toContain('original 1-0')
      expect((await f.open().run('claim operation window-b', 'claim-b')).restoreGrant).toBeUndefined()
      if (outcome === 'restore') await a.run('acknowledge operation', 'ack')
      if (outcome === 'keep') await a.run('dismiss operation', 'keep')
      if (outcome === 'send other') a.store.remember('other', { text: 'my new text', attachments: [] })
      expect(f.open().offer()).toBeUndefined()
      expect((await f.open().run('claim operation window-a', 'stale')).restoreGrant).toBeUndefined()
    },
  )

  it('lets the user explicitly accept observed history after a foreign head without repeating a lost RPC', async () => {
    const f = fixture()
    const command = await f.choose(0)
    f.api.revert.mockImplementation(async () => {
      f.setTurns([{ id: 'foreign' }])
      throw new Error('lost')
    })
    await f.navigation.run(command, 'operation')
    const restored = f.open()
    const unknown = await restored.run('', 'reconcile')
    expect(unknown.choices?.[0]?.command).toBe('/rewind accept-history operation')
    await restored.run('accept-history foreign', 'stale')
    expect(restored.blocked).toBe(true)
    expect((await restored.run('accept-history operation', 'accept')).detail).toContain(
      'Actual engine history accepted',
    )
    expect(f.open().blocked).toBe(false)
    expect(f.api.revert).toHaveBeenCalledTimes(1)
    expect(f.hooks.apply).not.toHaveBeenCalled()
  })

  it('does not infer an editable original from native text or a steered message', async () => {
    const f = fixture(1)
    f.api.historyTurn.mockResolvedValue({ id: 't0', items: [{ type: 'userMessage', id: 'i0', clientId: 's0-1' }] })
    expect((await f.navigation.run('', 'list')).choices).toEqual([])
    expect(f.api.revert).not.toHaveBeenCalled()
  })

  it('persists the bounded picker and confirmation across restart without taking ownership of input', async () => {
    const f = fixture()
    const listed = await f.navigation.run('', 'list')
    const restored = f.open()
    expect(restored.current()).toEqual(listed)
    expect(restored.blocked).toBe(false)
    const picked = await restored.run(listed.choices![1]!.command.replace('/rewind ', ''), 'pick')
    expect(f.open().current()).toEqual(picked)
    const cancelled = await f.open().run(picked.cancel!.replace('/rewind ', ''), 'cancel')
    expect(cancelled.detail).toContain('cancelled')
    expect(f.open().current()).toEqual(cancelled)
    expect(f.api.revert).not.toHaveBeenCalled()
  })

  it('does not let another picker cancellation close the current picker', async () => {
    const f = fixture()
    const old = await f.navigation.run('', 'old')
    const current = await f.navigation.run('', 'current')
    expect(await f.navigation.run(old.cancel!.replace('/rewind ', ''), 'stale')).toEqual(current)
    expect(f.open().current()).toEqual(current)
  })

  it('reads only one bounded page and its boundary neighbour, with first-item lookups only', async () => {
    const f = fixture(60, 0)
    f.api.history.mockImplementation(async (cursor?: string) => {
      const start = Number(cursor ?? 0)
      return {
        data: Array.from({ length: 20 }, (_, i) => ({ id: `t${59 - start - i}`, status: 'completed' })),
        nextCursor: start < 40 ? String(start + 20) : null,
      }
    })
    const first = await f.navigation.run('', 'page1')
    expect(f.api.history.mock.calls).toEqual([[undefined], ['20']])
    expect(f.api.historyTurn).toHaveBeenCalledTimes(20)
    expect(first.choices).toHaveLength(21)
    const older = first.choices!.at(-1)!.command.replace('/rewind ', '')
    f.api.history.mockClear()
    f.api.historyTurn.mockClear()
    const second = await f.open().run(older, 'page2')
    expect(f.api.history.mock.calls).toEqual([['20'], [], ['40']])
    expect(f.api.historyTurn).toHaveBeenCalledTimes(20)
    expect(second.choices![0]!.label).toContain('original 39-0')
    expect(f.api.revert).not.toHaveBeenCalled()
  })

  it('uses native turn membership rather than source insertion order to discard steers', async () => {
    const f = fixture(4, 3)
    f.store.update((state) => {
      state.sources = Object.fromEntries(Object.entries(state.sources).reverse())
    })
    const command = await f.choose(1)
    await f.navigation.run(command, 'operation')
    expect(Object.values(f.store.state.sources).every((source) => ['t0', 't1'].includes(source.turnId!))).toBe(true)
    expect(Object.keys(f.store.state.sources)).toHaveLength(8)
  })

  it.each(['inProgress', 'review'])('rechecks eligibility at commit (%s)', async (status) => {
    const f = fixture()
    const command = await f.choose(0)
    f.api.history.mockResolvedValue({
      data: [{ id: 't3', status }],
      nextCursor: null,
    })
    await f.navigation.run(command, 'operation')
    expect(f.api.revert).not.toHaveBeenCalled()
  })

  it('reports legacy RPC refusal and releases sending without publishing a restored draft', async () => {
    const f = fixture()
    const command = await f.choose(0)
    f.api.revert.mockRejectedValue(new JsonRpcError(-32600, 'thread/revert only supports paginated threads'))
    const result = await f.navigation.run(command, 'operation')
    expect(result.detail).toContain('only supports paginated threads')
    expect(result.restore).toBeUndefined()
    expect(f.open().blocked).toBe(false)
    expect(f.hooks.apply).not.toHaveBeenCalled()
  })

  it.each(['shortened', 'unchanged', 'foreign'])(
    'reconciles a lost reply with %s history after restart without repeating RPC',
    async (outcome) => {
      const f = fixture()
      const command = await f.choose(0)
      f.api.revert.mockImplementation(async () => {
        if (outcome === 'shortened') f.setTurns([{ id: 't2' }])
        if (outcome === 'foreign') f.setTurns([{ id: 'foreign' }])
        throw new Error('transport lost')
      })
      expect((await f.navigation.run(command, 'operation')).detail).toContain('unconfirmed')
      const restored = f.open()
      expect(restored.blocked).toBe(true)
      const result = await restored.run('', 'retry')
      expect(f.api.revert).toHaveBeenCalledTimes(1)
      expect(restored.blocked).toBe(outcome === 'foreign')
      expect(!!result.restore).toBe(outcome === 'shortened')
      if (outcome === 'shortened') expect(result.detail).toContain('authorship of the change is unconfirmed')
      expect(f.hooks.apply).toHaveBeenCalledTimes(outcome === 'shortened' ? 1 : 0)
    },
  )

  it('retains an intent across projection/publication failures and replays an offer until explicit acknowledgement', async () => {
    const f = fixture()
    const command = await f.choose(0)
    f.hooks.apply.mockImplementationOnce(() => {
      throw new Error('disk unavailable')
    })
    await expect(f.navigation.run(command, 'operation')).rejects.toThrow('disk unavailable')
    const restored = f.open()
    expect(restored.blocked).toBe(true)
    const result = await restored.run('', 'retry')
    expect(f.api.revert).toHaveBeenCalledTimes(1)
    expect(result.restore?.requestId).toBe('operation')
    expect(f.open().offer()).toEqual(result)
    await restored.run('acknowledge foreign', 'ack1')
    expect(f.open().offer()).toEqual(result)
    await restored.run('acknowledge operation', 'ack2')
    expect(f.open().offer()).toBeUndefined()
  })
})
