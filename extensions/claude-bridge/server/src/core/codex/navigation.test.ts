import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexNavigation } from './navigation'
import { NavigationStore } from './navigation-store'
import { JsonRpcError } from './jsonrpc'
import type { HistoryTurn } from './codex-session'

const homes: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true }) })
function fixture(count = 4, steers = 2) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-navigation-'))
  homes.push(home)
  const store = new NavigationStore(path.join(home, 'navigation.json'))
  let turns: HistoryTurn[] = []
  for (let i = 0; i < count; i++) {
    for (let j = 0; j <= steers; j++) {
      store.remember(`s${i}-${j}`, { text: `original ${i}-${j}\n────\n(current)`, attachments: [] })
      store.accepted(`s${i}-${j}`, `t${i}`)
    }
    turns.unshift({ id: `t${i}`, status: 'completed', items: [{ type: 'userMessage', id: `i${i}`, clientId: `s${i}-0` }] })
  }
  const api = {
    history: vi.fn(async () => ({ data: turns.map(({ items: _, ...turn }) => turn), nextCursor: null })),
    historyTurn: vi.fn(async (id: string) => turns.find(turn => turn.id === id)!),
    revert: vi.fn(async (id: string) => { turns = turns.slice(turns.findIndex(turn => turn.id === id) + 1) }),
  }
  const release = vi.fn()
  const hooks = { busy: vi.fn(() => false), hold: vi.fn(async () => release), prepare: vi.fn(), apply: vi.fn() }
  const open = () => new CodexNavigation(new NavigationStore(store.file), () => api, hooks)
  const navigation = new CodexNavigation(store, () => api, hooks)
  const choose = async (index: number) => {
    const listed = await navigation.run('', 'list')
    const picked = await navigation.run(listed.choices![index]!.command.replace('/rewind ', ''), 'pick')
    return picked.choices![0]!.command.replace('/rewind ', '')
  }
  return { home, store, api, hooks, release, navigation, open, choose, setTurns: (value: HistoryTurn[]) => { turns = value } }
}

describe('native turn navigation', () => {
  it('removes whole turns for arbitrary steer multiplicities and preserves the exact Bridge original', async () => {
    for (let count = 1; count <= 6; count++) for (let steers = 0; steers <= 3; steers++) {
      const f = fixture(count, steers)
      const command = await f.choose(count - 1)
      const result = await f.navigation.run(command, 'operation')
      expect(f.api.revert).toHaveBeenCalledExactlyOnceWith('t0')
      expect(f.api.historyTurn.mock.calls.every(call => /^t\d+$/.test(call[0]))).toBe(true)
      expect(result.restore?.draft).toEqual({ text: 'original 0-0\n────\n(current)', attachments: [] })
      expect(f.store.state.sources).toEqual({})
      expect(f.navigation.blocked).toBe(false)
      expect(f.hooks.apply).toHaveBeenCalledTimes(1)
      expect(f.release).toHaveBeenCalledTimes(1)
    }
  })

  it.each(['busy', 'changed head', 'changed first item', 'changed attachment'])('refuses %s before any mutation', async reason => {
    const f = fixture()
    const attachment = path.join(f.home, 'original.txt')
    if (reason === 'changed attachment') {
      fs.writeFileSync(attachment, 'before')
      f.store.update(state => { delete state.sources['s3-0'] })
      f.store.remember('s3-0', { text: 'file', attachments: [{ path: attachment, name: 'original.txt', ext: 'txt' }] })
      f.store.accepted('s3-0', 't3')
    }
    const command = await f.choose(0)
    if (reason === 'busy') f.hooks.busy.mockReturnValue(true)
    if (reason === 'changed head') f.setTurns([{ id: 'new', status: 'completed' }])
    if (reason === 'changed first item') f.api.historyTurn.mockResolvedValue({ id: 't3', items: [{ type: 'userMessage', id: 'foreign', clientId: 's3-0' }] })
    if (reason === 'changed attachment') fs.writeFileSync(attachment, 'after')
    await f.navigation.run(command, 'operation')
    expect(f.api.revert).not.toHaveBeenCalled()
    expect(f.hooks.apply).not.toHaveBeenCalled()
    expect(f.navigation.blocked).toBe(false)
  })

  it('does not infer an editable original from native text or a steered message', async () => {
    const f = fixture(1)
    f.api.historyTurn.mockResolvedValue({ id: 't0', items: [{ type: 'userMessage', id: 'i0', clientId: 's0-1' }] })
    expect((await f.navigation.run('', 'list')).choices).toEqual([])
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

  it.each(['shortened', 'unchanged', 'foreign'])('reconciles a lost reply with %s history after restart without repeating RPC', async outcome => {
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
  })

  it('retains an intent across projection/publication failures and replays an offer until explicit acknowledgement', async () => {
    const f = fixture()
    const command = await f.choose(0)
    f.hooks.apply.mockImplementationOnce(() => { throw new Error('disk unavailable') })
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
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk full') })
    expect(() => f.store.update(state => { state.sources = {} })).toThrow('disk full')
    expect(f.store.state).toEqual(before)
    expect(f.open().store.state).toEqual(before)
  })
})
