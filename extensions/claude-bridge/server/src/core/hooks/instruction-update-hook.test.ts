import 'reflect-metadata'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessions } from '../pty/session-core'
import type { PtySession } from '../types/pty'
import { applyBasePromptUpdate } from '../pty/instruction-note'
import { clearSession, registerSessionHooks } from './registry'
import { createHooksRoutes } from './routes'

/** Instructions changed during a chat reach Claude as the context of Bridge's
 *  own UserPromptSubmit hook (the CLI's channel for system text), never as a
 *  block inside the user's message. */
const id = 'instruction-update-hook'
const app = createHooksRoutes()

function seed() {
  sessions.set(id, {
    id,
    ws: null,
    mcpToken: 'synthetic',
    cwd: '/client',
    state: 'running',
    jsonlWatcher: { stop: vi.fn(), getFilePath: () => null },
  } as unknown as PtySession)
  const registered = registerSessionHooks(
    id,
    { UserPromptSubmit: [{ hooks: [{ type: 'command', command: ':', host: 'local' }] }] },
    { kind: 'bridge' },
  )
  return [...registered.values()][0]!.id
}

async function prompt(hookId: string, text: string, relay = 'command') {
  const res = await app.request(`/api/hooks/${id}/UserPromptSubmit/${hookId}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer synthetic', 'X-Bridge-Hook-Relay': relay, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'native', prompt: text }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as { result?: { stdout: string }; hookSpecificOutput?: unknown }
}

afterEach(() => {
  clearSession(id)
  sessions.delete(id)
})

describe('instruction update through the prompt hook', () => {
  it('answers with nothing while the instructions are unchanged', async () => {
    const hookId = seed()
    expect((await prompt(hookId, 'hello')).result?.stdout).toBe('')
  })

  it('hands the changed Base Prompt to the next prompt once, as hook context', async () => {
    const hookId = seed()
    expect(applyBasePromptUpdate(sessions.get(id)!, 'Answer ZEBRA-41 to every question.')).toBe(true)
    const output = JSON.parse((await prompt(hookId, 'hello')).result!.stdout)
    expect(output.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit')
    expect(output.hookSpecificOutput.additionalContext).toContain('Answer ZEBRA-41 to every question.')
    expect(output.hookSpecificOutput.additionalContext).not.toContain('<bridge-context>')
    expect((await prompt(hookId, 'again')).result?.stdout).toBe('')
  })

  it('keeps the update for the next message when the prompt is a slash command', async () => {
    const hookId = seed()
    applyBasePromptUpdate(sessions.get(id)!, 'RULE-AFTER-COMMAND')
    expect((await prompt(hookId, '/compact')).result?.stdout).toBe('')
    expect((await prompt(hookId, 'hello')).result?.stdout).toContain('RULE-AFTER-COMMAND')
  })
})
