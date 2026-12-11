import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineDriver, SettingsOutcome } from './engine-driver'
import type { PtySession } from '../types/pty'
import { deferSettings } from './deferred-settings'

describe('one desired settings record', () => {
  let busy: boolean
  let session: PtySession
  let driver: EngineDriver
  const apply = vi.fn<(_: SettingsOutcome) => Promise<void>>()
  beforeEach(() => {
    vi.useFakeTimers()
    busy = true
    apply.mockReset().mockResolvedValue(undefined)
    session = {
      id: 's',
      state: 'running',
      model: 'old',
      effort: 'high',
      agentInput: { liveWork: () => (busy ? 'turn' : null) },
    } as unknown as PtySession
    driver = {
      settingsAtIdle: true,
      changeSettings: vi.fn(async (s, change) => ({
        kind: 'restart',
        model: 'model' in change ? change.model : s.model,
        effort: 'effort' in change ? change.effort : 'default',
      })),
    } as unknown as EngineDriver
  })
  afterEach(() => vi.useRealTimers())
  const pick = (change: Parameters<typeof deferSettings>[2], owns = () => true) =>
    deferSettings(session, driver, change, owns, apply)

  it('merges later effort with the latest model into one restart', async () => {
    pick({ model: 'first' })
    pick({ effort: 'low' })
    pick({ model: 'last' })
    pick({ effort: 'medium' })
    await vi.advanceTimersByTimeAsync(500)
    expect(driver.changeSettings).not.toHaveBeenCalled()
    busy = false
    await vi.advanceTimersByTimeAsync(100)
    expect(apply.mock.calls).toEqual([[{ kind: 'restart', model: 'last', effort: 'medium' }]])
    expect(session.model).toBe('old')
  })
  it('supersedes a pick even while its validation is pending', async () => {
    let resolve!: (outcome: SettingsOutcome) => void
    vi.mocked(driver.changeSettings).mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r
        }),
    )
    pick({ model: 'first' })
    busy = false
    await vi.advanceTimersByTimeAsync(100)
    pick({ model: 'last' })
    resolve({ kind: 'restart', model: 'first', effort: 'default' })
    await vi.advanceTimersByTimeAsync(100)
    expect(apply.mock.calls).toEqual([[{ kind: 'restart', model: 'last', effort: 'default' }]])
  })
  it.each(['disconnected', 'replaced', 'working-again'])('does not restart a %s owner', async (state) => {
    let owns = true
    pick({ model: 'last' }, () => owns)
    busy = false
    if (state === 'disconnected') owns = false
    if (state === 'replaced') session.isRestarting = true
    if (state === 'working-again') busy = true
    await vi.advanceTimersByTimeAsync(300)
    expect(apply).not.toHaveBeenCalled()
  })
  it('uses the last requester when another client replaces the desired value', async () => {
    pick({ model: 'first' }, () => false)
    const lastApply = vi.fn().mockResolvedValue(undefined)
    deferSettings(session, driver, { model: 'last' }, () => true, lastApply)
    busy = false
    await vi.advanceTimersByTimeAsync(100)
    expect(apply).not.toHaveBeenCalled()
    expect(lastApply).toHaveBeenCalledOnce()
  })
  it('keeps direct settings behavior for idle or non-deferred drivers and typed commands', () => {
    busy = false
    expect(pick({ model: 'idle' })).toBe(false)
    busy = true
    driver = { ...driver, settingsAtIdle: false }
    expect(pick({ model: 'direct' })).toBe(false)
    driver = { ...driver, settingsAtIdle: true }
    expect(pick({ effort: 'typed', typed: true })).toBe(false)
  })
})
