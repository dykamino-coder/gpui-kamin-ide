import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexNavigation } from './navigation'
import { NavigationStore } from './navigation-store'
import { JsonRpcError } from './jsonrpc'
import type { HistoryPage, HistoryTurn } from './codex-session'

const homes: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})
function fixture(count = 4, steers = 2) {
  const home = testDirectorySync(path.join(os.tmpdir(), 'codex-navigation-'))
  homes.push(home)
  const store = new NavigationStore(path.join(home, 'navigation.json'))
  let turns: HistoryTurn[] = []
  // Начальная история публикуется одной транзакцией. Инкрементальная запись
  // remember/accepted проверяется отдельным тестом с повторным открытием.
  if (count)
    store.update((state) => {
      for (let i = 0; i < count; i++)
        for (let j = 0; j <= steers; j++)
          state.sources[`s${i}-${j}`] = {
            draft: { text: `original ${i}-${j}\n────\n(current)`, attachments: [] },
            turnId: `t${i}`,
            boundary: j === 0,
          }
    })
  for (let i = 0; i < count; i++) {
    turns.unshift({
      id: `t${i}`,
      status: 'completed',
      items: [{ type: 'userMessage', id: `i${i}`, clientId: `s${i}-0` }],
    })
  }
  const api = {
    history: vi.fn(async (_cursor?: string): Promise<HistoryPage> => ({
      data: turns.map(({ items: _, ...turn }) => turn),
      nextCursor: null,
    })),
    // thread/items/list has no turn status; status belongs to turns/list.
    historyTurn: vi.fn(async (id: string): Promise<HistoryTurn> => ({
      id,
      items: turns.find((turn) => turn.id === id)?.items,
    })),
    revert: vi.fn(async (id: string) => {
      turns = turns.slice(turns.findIndex((turn) => turn.id === id) + 1)
    }),
  }
  const release = vi.fn()
  const hooks = {
    busy: vi.fn(() => false),
    hold: vi.fn(async () => release),
    prepare: vi.fn((id: string) =>
      turns.slice(0, turns.findIndex((turn) => turn.id === id) + 1).map((turn) => turn.id),
    ),
    apply: vi.fn(),
  }
  const open = () => new CodexNavigation(new NavigationStore(store.file), () => api, hooks)
  const navigation = new CodexNavigation(store, () => api, hooks)
  const choose = async (index: number) => {
    const listed = await navigation.run('', 'list')
    const picked = await navigation.run(listed.choices![index]!.command.replace('/rewind ', ''), 'pick')
    return picked.choices![0]!.command.replace('/rewind ', '')
  }
  return {
    home,
    store,
    api,
    hooks,
    release,
    navigation,
    open,
    choose,
    setTurns: (value: HistoryTurn[]) => {
      turns = value
    },
  }
}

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

  it('writes originals incrementally instead of rewriting all earlier prompt bodies', () => {
    const f = fixture(0)
    // Count serialized bytes, independently of antivirus/disk scheduling. Other
    // cases exercise persistence against real files, including reopening.
    const files = new Map<string, string>()
    vi.spyOn(fs, 'existsSync').mockImplementation((file) => files.has(String(file)))
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined)
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data) => {
      files.set(String(file), String(data))
    })
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      files.set(String(to), files.get(String(from))!)
      files.delete(String(from))
    })
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor) =>
      files.get(String(file))!) as typeof fs.readFileSync)
    for (let index = 0; index < 40; index++) {
      f.store.remember(`source-${index}`, { text: 'x'.repeat(10000), attachments: [] })
      f.store.accepted(`source-${index}`, `turn-${index}`)
    }
    const bytes = write.mock.calls.reduce((sum, [, data]) => sum + Buffer.byteLength(String(data)), 0)
    expect(bytes).toBeLessThan(1000000)
    expect(Object.keys(f.open().store.state.sources)).toHaveLength(40)
    expect(f.open().store.source('turn-0')?.[1].draft.text).toHaveLength(10000)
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

  it('keeps its in-memory operation when an atomic outcome write fails', () => {
    const f = fixture(1)
    const before = structuredClone(f.store.state)
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    expect(() =>
      f.store.update((state) => {
        state.sources = {}
      }),
    ).toThrow('disk full')
    expect(f.store.state).toEqual(before)
    expect(f.open().store.state).toEqual(before)
  })
})
