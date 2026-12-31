import { describe, expect, it } from 'vitest'
import type { ClientToServerMsg } from '../types/ws'
import { actionInSleep, sleepAction } from './session-ws-policy'
const expected = {
  'agent:set-default-engine': 'pass',
  'codex:models': 'pass',
  'commands:clear': 'pass',
  'commands:list': 'pass',
  'commands:output': 'pass',
  'commands:report': 'pass',
  'commands:stop': 'pass',
  'elicitation:response': 'ignore',
  'engine:models': 'pass',
  'history:read': 'pass',
  'hook:response': 'pass',
  'jsonl:download-request': 'pass',
  'jsonl:segment-request': 'pass',
  'jsonl:subagent-select': 'ignore',
  'jsonl:sync-request': 'wake',
  'mcp:denied': 'pass',
  'mcp:executor-ready': 'ignore',
  'mcp:permission-check': 'ignore',
  'mcp:progress': 'ignore',
  'mcp:receipt': 'ignore',
  'mcp:register-external-content': 'ignore',
  'mcp:register-external-tools': 'ignore',
  'mcp:response': 'pass',
  'mcp:todo-check': 'ignore',
  'session:change-claude-permission-mode': 'wake',
  'session:change-effort': 'wake',
  'session:change-model': 'wake',
  'client-elicitation:cancel': 'pass',
  'client-elicitation:request': 'pass',
  'session:codex-collaboration': 'wake',
  'session:config-ready': 'wake',
  'session:conversation-id-ack': 'ignore',
  'session:create': 'release',
  'session:delete-data': 'pass',
  'session:drawn': 'ignore',
  'session:console-request': 'ignore',
  'session:console-visible': 'ignore',
  'session:end': 'release',
  'session:input': 'wake',
  'session:interrupt': 'ignore',
  'session:ping': 'wake',
  'session:resize': 'ignore',
  'session:resume': 'release',
  'session:submission-action': 'ignore',
  'session:submitText': 'wake',
  'session:switch-engine': 'pass',
  'session:update-base-prompt': 'ignore',
  'session:warm': 'warm',
  'session:workspace-permission': 'wake',
} satisfies Record<ClientToServerMsg['type'], ReturnType<typeof sleepAction>>
describe('sleep message policy', () => {
  it.each(Object.entries(expected))('%s → %s', (type, action) => expect(sleepAction(type)).toBe(action))
  it('keeps the fallback for future messages and command extensions', () => {
    expect(sleepAction('future:message')).toBe('wake')
    expect(sleepAction('commands:future')).toBe('pass')
    expect(sleepAction('constructor')).toBe('wake')
  })
})

it('starts a sleeping chat for a changed permission mode, not for the one it was opened with', () => {
  const chat = { launchConfig: { workspacePermission: 'readOnly' } } as never
  const mode = (value: string) => ({ type: 'session:workspace-permission', mode: value })
  expect(actionInSleep(mode('readOnly'), chat, false)).toBe('ignore')
  expect(actionInSleep(mode('ask'), chat, false)).toBe('wake')
  // Changed and changed back while the engine starts: the last one must reach it.
  expect(actionInSleep(mode('readOnly'), chat, true)).toBe('wake')
})
