import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({ root: '' }))
vi.mock('./user-config-snapshot', () => ({
  userConfigSnapshot: () => ({
    user: fixture.root,
    project: undefined,
    pluginRoot: path.join(fixture.root, 'plugins'),
  }),
}))
import { submitTextToSession } from './session-io'
import { SessionCliControl } from './session-cli-control'
import { clearSessionInputState, setSessionPromptReady } from './session-input-coordinator'
import type { PtySession } from '../types/pty'
afterEach(() => {
  if (fixture.root) fs.rmSync(fixture.root, { recursive: true, force: true })
})
it.each(['codex', 'antigravity'])('%s submits expanded command, not raw slash text, on the real route', (engine) => {
  fixture.root = testDirectorySync(path.join(os.tmpdir(), 'bridge-command-route-'))
  fs.mkdirSync(path.join(fixture.root, 'commands'))
  fs.writeFileSync(path.join(fixture.root, 'commands/audit-user.md'), 'Reply exactly COMMAND_MARKER $ARGUMENTS')
  const submit = vi.fn()
  const active = {
    id: 'test',
    engine,
    bearerHash: 'test',
    state: 'running',
    ws: { readyState: 3 },
    agentInput: { submit },
  } as unknown as PtySession
  submitTextToSession(active, '/audit-user ARG')
  expect(submit.mock.calls[0]![0]).toContain('Reply exactly COMMAND_MARKER ARG')
  expect(submit.mock.calls[0]![2]).toBe('/audit-user ARG')
})

it('expands a command through the actual terminal queue while retaining the original receipt', () => {
  vi.useFakeTimers()
  fixture.root = testDirectorySync(path.join(os.tmpdir(), 'bridge-command-route-'))
  fs.mkdirSync(path.join(fixture.root, 'commands'))
  fs.writeFileSync(path.join(fixture.root, 'commands/audit-user.md'), 'Reply exactly TERMINAL_MARKER $ARGUMENTS')
  const writes: string[] = []
  const frames: any[] = []
  let echo: ((data: string) => void) | undefined
  const active = {
    id: 'component-terminal',
    engine: 'antigravity',
    bearerHash: 'test',
    state: 'running',
    ws: { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) },
    pty: {
      write: (data: string) => {
        writes.push(data)
        if (data.includes('\x1b[200~')) setTimeout(() => echo?.('echo'), 1)
      },
      onData: (callback: (data: string) => void) => {
        echo = callback
        return {
          dispose: () => {
            echo = undefined
          },
        }
      },
    },
  } as unknown as PtySession
  const control = new SessionCliControl(active, undefined, undefined, { holdQueue: true })
  try {
    setSessionPromptReady(active, true)
    control.nativeStatus('idle')
    submitTextToSession(active, '/audit-user ARG', 'command')
    vi.advanceTimersByTime(3000)
    expect(writes.join('')).toContain('Reply exactly TERMINAL_MARKER ARG')
    // The typed line rides after the hidden expansion: the paste never opens
    // with a `/` the CLI would take as its own command.
    expect(writes.join('')).not.toMatch(/\x1b\[200~\s*\//)
    expect(writes.join('')).toMatch(/-->\n<bridge-context>[\s\S]*<\/bridge-context>\n\n\/audit-user ARG/)
    expect(frames.filter((frame) => frame.id === 'command').length).toBeGreaterThan(0)
    expect(frames.filter((frame) => frame.id === 'command').every((frame) => frame.text === '/audit-user ARG')).toBe(
      true,
    )
  } finally {
    control.close()
    clearSessionInputState(active)
    vi.useRealTimers()
  }
})
