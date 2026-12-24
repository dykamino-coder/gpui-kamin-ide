import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { applyDeterministicStatus, BRIDGE_STATUS_EVENTS } from './bridge-status-hooks'
import {
  clearSessionInputState,
  getSessionInputSnapshot,
  setSessionPromptReady,
} from '../pty/session-input-coordinator'
import { engineDrivers } from '../pty/engine-drivers'

vi.mock('../pty/session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

// A Claude turn an API error ends (its weekly limit) runs StopFailure, not
// Stop. The chat must read it as ended: otherwise an engine switch takes it
// for a running turn, interrupts it, waits for it and stops its CLI politely.
describe('a turn ended by an engine error', () => {
  it('is an ended turn: prompt ready, not working, and no running turn to settle on a switch', () => {
    const frames: any[] = []
    const session = { id: 'limit', state: 'running', ws: { send: (f: any) => frames.push(f) } } as unknown as PtySession
    setSessionPromptReady(session, true)
    applyDeterministicStatus(session, 'UserPromptSubmit', {} as never)
    const claude = engineDrivers().find((driver) => driver.id === 'claude')!
    expect(claude.switchTurn!.working(session)).toBe(true)
    applyDeterministicStatus(session, 'StopFailure', { error: 'rate_limit' } as never)
    expect(getSessionInputSnapshot(session).promptReady).toBe(true)
    expect(claude.switchTurn!.working(session)).toBe(false)
    expect(frames.at(-1)).toMatchObject({ type: 'session:activity', isWorking: false, promptReady: true })
    expect(BRIDGE_STATUS_EVENTS).toContain('StopFailure')
    clearSessionInputState(session)
  })
})
