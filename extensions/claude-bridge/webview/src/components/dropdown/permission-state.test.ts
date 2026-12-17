import { describe, expect, it } from 'vitest'
import { bridgeToolsTabPermission, consoleTabPermission } from './permission-state'
import type { TabInfo } from '@kamin/bridge-contracts/types'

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
