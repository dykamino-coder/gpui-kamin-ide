import { describe, expect, it } from 'vitest'
import { bridgeToolsTabPermission, consoleTabPermission } from './permission-state'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { jsonlEntriesByTab } from '../../signals/jsonl'

function makeTab(overrides: Partial<TabInfo>): TabInfo {
  return {
    id: 'tab-1',
    title: 'Session',
    status: 'connected',
    engine: 'codex',
    workspacePermission: 'bypassPermissions',
    ...overrides,
  } as TabInfo
}

describe('permission-state Bridge tools independence', () => {
  it('keeps Console (CLI) at Bypass when Bridge tools is overridden to Manual on Codex', () => {
    const tab = makeTab({
      engine: 'codex',
      workspacePermission: 'ask',
      permissionSelection: { workspace: 'ask', engine: 'bypassPermissions', origin: 'manual' },
    })
    expect(bridgeToolsTabPermission(tab)).toBe('ask')
    expect(consoleTabPermission(tab)).toBe('bypassPermissions')
  })

  it('keeps Console (CLI) at Bypass when Bridge tools is overridden to Manual on Antigravity', () => {
    const tab = makeTab({
      engine: 'antigravity',
      workspacePermission: 'ask',
      permissionSelection: { workspace: 'ask', engine: 'bypassPermissions', origin: 'manual' },
      claudePermissions: { available: ['default', 'acceptEdits', 'auto', 'plan'], selected: 'default' },
    })
    expect(bridgeToolsTabPermission(tab)).toBe('ask')
    expect(consoleTabPermission(tab)).toBe('bypassPermissions')
  })

  it('falls back to workspace permission on Antigravity default when no engine selection exists', () => {
    const tab = makeTab({
      engine: 'antigravity',
      workspacePermission: 'dontAsk',
      claudePermissions: { available: ['default', 'plan'], selected: 'default' },
    })
    expect(consoleTabPermission(tab)).toBe('dontAsk')
  })
})

// Live: an old chat left in Manual opened as "Manual · Tools: Bypass" and stayed
// so until its first message.
describe('Bridge tools of an old chat that sleeps', () => {
  const asleep = (mode: string, overrides: Partial<TabInfo> = {}) => {
    jsonlEntriesByTab.value = new Map([
      ['tab-1', [{ type: 'user', sessionId: 'chat', permissionMode: mode }]],
    ]) as unknown as typeof jsonlEntriesByTab.value
    return bridgeToolsTabPermission(makeTab({ engine: 'claude', conversationId: 'chat', ...overrides }))
  }

  it('show the mode the chat last ran in', () => {
    expect(asleep('default')).toBe('ask')
    expect(asleep('acceptEdits')).toBe('acceptEdits')
    expect(asleep('bypassPermissions')).toBe('bypassPermissions')
    expect(asleep('plan')).toBe('bypassPermissions')
  })

  it('show the choice once there is one', () => {
    const choice = { workspace: 'bypassPermissions', engine: 'bypassPermissions', origin: 'manual' } as const
    expect(asleep('default', { permissionSelection: choice })).toBe('bypassPermissions')
    expect(asleep('bypassPermissions', { workspacePermission: 'ask' })).toBe('ask')
  })
})
