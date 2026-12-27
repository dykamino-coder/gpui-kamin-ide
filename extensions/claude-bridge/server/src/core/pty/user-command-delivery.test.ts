import 'reflect-metadata'
import { skillCommands } from '@kamin/bridge-contracts/session-commands'
import { engineDescriptor } from '../engine/engines'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
describe.each(['claude', 'codex', 'antigravity'] as const)('%s command delivery', (engine) => {
  it.each([
    ['audit-user.md', 'audit-user'],
    ['audit.v2.md', 'audit.v2'],
    ['обзор.md', 'обзор'],
    ['C++.md', 'C++'],
    ['check[1].md', 'check[1]'],
    ['Review.MD', 'Review'],
    ['sub/Fix.v3.Md', 'sub/Fix.v3'],
  ])('runs the menu command for %s', (file, name) => {
    fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-command-route-'))
    const target = path.join(fixture.root, 'commands', file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, 'Reply exactly COMMAND_MARKER $ARGUMENTS')
    const submit = vi.fn()
    const active = {
      id: 'test',
      engine,
      bearerHash: 'test',
      state: 'running',
      ws: { readyState: 3 },
      agentInput: { submit },
    } as unknown as PtySession
    const typed = skillCommands([{ name }])[0]!.name + ' ARG'
    submitTextToSession(active, typed)
    const sent = submit.mock.calls[0]!
    if (engineDescriptor(engine).userComponents === 'native') expect(sent[0]).toBe(typed)
    else {
      expect(sent[0]).toContain('Reply exactly COMMAND_MARKER ARG')
      expect(sent[2]).toBe(typed)
    }
  })
})

it('expands a command through the actual terminal queue while retaining the original receipt', () => {
  vi.useFakeTimers()
  fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-command-route-'))
  fs.mkdirSync(path.join(fixture.root, 'commands'))
  fs.writeFileSync(path.join(fixture.root, 'commands/audit-user.md'), 'Reply exactly TERMINAL_MARKER $ARGUMENTS')
  const writes: string[] = []
  const frames: { id?: string; text?: string }[] = []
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
