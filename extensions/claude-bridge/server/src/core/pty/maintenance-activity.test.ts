import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { applyDeterministicStatus } from '../hooks/bridge-status-hooks'
import type { CliModTransport } from './cli-mod-transport'
import { engineDriver } from './engine-drivers'
import { refreshUserConfigurations } from '../sync/refresh-configurations'
import { SessionCliControl } from './session-cli-control'
import { reportConsoleActivity } from './session-output-activity'
import {
  clearSessionInputState,
  getSessionInputSnapshot,
  prepareAtFirstPrompt,
  requestMaintenanceSubmission,
  setSessionPromptReady,
  submitCoordinatedText,
  writeCoordinatedInput,
} from './session-input-coordinator'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function fixture() {
  const activity: Array<{ isWorking: boolean; promptReady?: boolean }> = []
  const write = vi.fn()
  const session = {
    id: 'quiet',
    state: 'running',
    pty: { write, onData: () => ({ dispose() {} }) },
    ws: {
      readyState: 1,
      bufferedAmount: 0,
      send(raw: string) {
        const msg = JSON.parse(raw)
        if (msg.type === 'session:activity') activity.push(msg)
      },
    },
  } as unknown as PtySession
  const reload = (text: string) => {
    setSessionPromptReady(session, true)
    requestMaintenanceSubmission(session, 'reload', text)
    vi.advanceTimersByTime(3000)
    expect(write).toHaveBeenCalledWith('\r')
    expect(getSessionInputSnapshot(session).activeKind).toBeNull()
  }
  return { session, activity, reload, write }
}

it('ignores the Windows process title at startup and still reports CLI work', () => {
  const { session, activity } = fixture()
  reportConsoleActivity(session, '\x1b]0;C:\\Program Files\\Runtime\\node.exe\x07')
  expect(activity).toEqual([])
  expect(session.sessionTitle).toBeUndefined()
  reportConsoleActivity(session, '\x1b]0;◐ Running\x07')
  expect(activity).toEqual([expect.objectContaining({ isWorking: true, rawTitle: '◐ Running' })])
})

it.each([
  ['My chat', false],
  ['✳ My chat', false],
  ['› My chat', false],
  ['🚀 My chat', false],
  ['Мой чат', false],
  ['◐ My chat', true],
  ['◑ My chat', true],
  ['⠂ My chat', true],
  ['⠐ My chat', true],
])('the title «%s» means work: %s', (title, isWorking) => {
  const { session, activity } = fixture()
  reportConsoleActivity(session, `\x1b]0;${title}\x07`)
  expect(activity).toEqual([expect.objectContaining({ isWorking })])
})
it('a published skill change uses the actual driver routes and makes no chat look busy', () => {
  const chats = (['claude', 'antigravity', 'codex'] as const).map((engine) => {
    const { session, activity, write } = fixture()
    Object.assign(session, { id: engine, engine, bearerHash: 'owner', cwd: 'project' })
    const config = engineDriver(engine).userConfiguration!
    // Leave the actual reload policy and prompt queue in place, with no disk or account.
    if (config.prepare) vi.spyOn(config, 'prepare').mockReturnValue({ activate() {}, apply: () => true, dispose() {} })
    else vi.spyOn(config, 'refresh').mockReturnValue(true)
    const control = config.reloadSkillsCommand ? new SessionCliControl(session) : undefined
    control?.nativeStatus('idle')
    return { session, activity, write, control }
  })
  try {
    refreshUserConfigurations(
      'owner',
      undefined,
      undefined,
      { revision: () => 'new' },
      chats.map((c) => c.session),
    )
    vi.advanceTimersByTime(3000)
    expect(chats[0]!.write).toHaveBeenCalledWith(expect.stringContaining('/reload-skills'))
    expect(chats[1]!.write).toHaveBeenCalledWith(expect.stringContaining('/skills reload'))
    expect(chats[2]!.write).not.toHaveBeenCalled()
    for (const { control, activity } of chats) {
      control?.nativeStatus('working')
      control?.nativeStatus('done')
      expect(activity.some((frame) => frame.isWorking)).toBe(false)
    }
  } finally {
    for (const { control, session } of chats) {
      control?.close()
      clearSessionInputState(session)
    }
  }
})

it('driver preparation can cover the prompt without starting work', async () => {
  const { session, activity } = fixture()
  const control = new SessionCliControl(session)
  try {
    prepareAtFirstPrompt(session, async () => {
      control.nativeStatus('working')
      control.nativeStatus('done')
      return 'done'
    })
    control.nativeStatus('idle')
    await vi.advanceTimersByTimeAsync(10)
    expect(activity.some((frame) => frame.isWorking)).toBe(false)
    expect(getSessionInputSnapshot(session).activeKind).toBeNull()
  } finally {
    control.close()
    clearSessionInputState(session)
  }
})

it('the mod can run a command with no turn, then start a turn without an idle gap', () => {
  const { session, activity, reload } = fixture()
  const mod = {
    healthy: () => true,
    whenEmpty: () => {},
    holdsWhileBusy: true,
  } as unknown as CliModTransport
  const control = new SessionCliControl(session, mod)
  try {
    mod.onTurn(null)
    reload('/reload-skills')
    mod.onInputState('command')
    control.replay()
    expect(control.busy()).toBe(true)
    expect(getSessionInputSnapshot(session).promptReady).toBe(false)
    expect(activity.at(-1)).toMatchObject({ promptReady: false })
    expect(activity.some((frame) => frame.isWorking)).toBe(false)
    mod.onTurn('real-turn')
    expect(activity.at(-1)?.isWorking).toBe(true)
    mod.onTurn(null)
    mod.onInputState('ready')
    expect(activity.at(-1)).toMatchObject({ isWorking: false, promptReady: true })
  } finally {
    control.close()
    clearSessionInputState(session)
  }
})

it.each(['message', 'console'])('terminal work after a reload belongs to the next %s', (source) => {
  const { session, activity, reload } = fixture()
  const control = new SessionCliControl(session)
  try {
    control.nativeStatus('idle')
    reload('/skills reload')
    control.nativeStatus('idle')
    control.nativeStatus('working')
    control.snapshot()
    expect(control.busy()).toBe(true)
    expect(activity.some((frame) => frame.isWorking)).toBe(false)
    control.nativeStatus('done')
    if (source === 'console') writeCoordinatedInput(session, 'hello\r')
    else submitCoordinatedText(session, 'hello')
    vi.advanceTimersByTime(3000)
    control.nativeStatus('working')
    expect(activity.at(-1)?.isWorking).toBe(true)
  } finally {
    control.close()
    clearSessionInputState(session)
  }
})

it('legacy title and hook reports do not announce maintenance, or hide a later user command', () => {
  const { session, activity, reload } = fixture()
  const busy = () => {
    reportConsoleActivity(session, '\x1b]0;◐ Running\x07')
    applyDeterministicStatus(session, 'UserPromptSubmit', {
      session_id: session.id,
      hook_event_name: 'UserPromptSubmit',
    })
  }
  try {
    reload('/reload-skills')
    busy()
    expect(activity.some((frame) => frame.isWorking)).toBe(false)
    applyDeterministicStatus(session, 'Stop', { session_id: session.id, hook_event_name: 'Stop' })
    writeCoordinatedInput(session, '/reload-skills\r')
    busy()
    expect(activity.filter((frame) => frame.isWorking)).toHaveLength(2)
  } finally {
    clearSessionInputState(session)
  }
})
