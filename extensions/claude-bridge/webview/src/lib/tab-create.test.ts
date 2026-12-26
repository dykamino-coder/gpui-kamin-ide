import { describe, expect, it, vi } from 'vitest'
import { createTabExplicit } from './tab-create'
import type { ConnectionConfig } from '@kamin/bridge-contracts/types'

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

  it('preserves the original failure when the port also rejects cleanup', async () => {
    const failure = new Error('deadline')
    const snd = vi.fn(() => {
      throw new Error('port closed')
    })
    const inv = vi.fn().mockRejectedValue(failure)
    await expect(createTabExplicit(inv, snd, { ...config, tabId: 'known' })).rejects.toBe(failure)
    expect(snd).toHaveBeenCalledExactlyOnceWith('tab:close', 'known')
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

describe('resumeSession follows the same contract', () => {
  it('accepts the tab already holding the conversation without undoing anything', async () => {
    const snd = vi.fn()
    const inv = vi.fn(async () => 'holder-tab')
    const { resumeTabExplicit } = await import('./tab-create')
    await expect(resumeTabExplicit(inv, snd, { ...config, conversationId: 'c' }, () => 'minted-r')).resolves.toBe(
      'holder-tab',
    )
    expect(inv).toHaveBeenCalledWith('session:resume', { ...config, conversationId: 'c', tabId: 'minted-r' })
    expect(snd).not.toHaveBeenCalled()
  })

  it('undoes a resume whose outcome is unknown', async () => {
    const snd = vi.fn()
    const { resumeTabExplicit } = await import('./tab-create')
    await expect(
      resumeTabExplicit(
        async () => {
          throw new Error('deadline')
        },
        snd,
        { ...config, conversationId: 'c' },
        () => 'minted-s',
      ),
    ).rejects.toThrow()
    expect(snd).toHaveBeenCalledExactlyOnceWith('tab:close', 'minted-s')
  })
})
