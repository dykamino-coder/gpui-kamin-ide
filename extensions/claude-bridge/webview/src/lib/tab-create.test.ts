import { describe, expect, it, vi } from 'vitest'
import { createTabExplicit } from './tab-create'
import type { ConnectionConfig } from '../../shared/types'

const config = { serverUrl: 'ws://synthetic', token: 'synthetic-token', cwd: '/p' } as ConnectionConfig

describe('createTab returns the new id or fails, never completes behind the caller', () => {
  it('sends the minted id and returns it', async () => {
    const inv = vi.fn(async (_c: string, cfg: any) => cfg.tabId)
    const snd = vi.fn()
    await expect(createTabExplicit(inv, snd, config, () => 'minted-1')).resolves.toBe('minted-1')
    expect(inv).toHaveBeenCalledExactlyOnceWith('tab:create', { ...config, tabId: 'minted-1' })
    expect(snd).not.toHaveBeenCalled()
  })

  it('undoes a create whose outcome is unknown (deadline) by closing the same id', async () => {
    const order: string[] = []
    const inv = vi.fn(async () => {
      order.push('create')
      throw new Error('Invoke deadline exceeded; operation outcome may be unknown')
    })
    const snd = vi.fn((channel: string, ...args: unknown[]) => {
      order.push(`${channel}:${String(args[0])}`)
    })
    await expect(createTabExplicit(inv, snd, config, () => 'minted-2')).rejects.toThrow(/deadline/)
    expect(order).toEqual(['create', 'tab:close:minted-2'])
  })

  it('treats an answer naming another tab as a failure and closes its own id', async () => {
    const snd = vi.fn()
    await expect(
      createTabExplicit(
        async () => 'other',
        snd,
        config,
        () => 'minted-3',
      ),
    ).rejects.toThrow(/answered other/)
    expect(snd).toHaveBeenCalledExactlyOnceWith('tab:close', 'minted-3')
  })
})
