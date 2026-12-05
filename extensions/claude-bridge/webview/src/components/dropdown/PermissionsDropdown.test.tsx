import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VNode } from 'preact'
import type { TabInfo } from '../../../shared/types'
import { DropdownOption } from './DropdownOption'

const api = vi.hoisted(() => ({
  changeClaudePermissionMode: vi.fn(), changePermissionMode: vi.fn(), openPermissionConsole: vi.fn(), changeCodexCollaboration: vi.fn(),
}))
vi.mock('preact/hooks', () => ({ useState: () => [null, vi.fn()] }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => api }))

import { PermissionsDropdown } from './PermissionsDropdown'
import { WorkspaceApprovalsDropdown } from './WorkspaceApprovalsDropdown'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'

function show(overrides: Partial<TabInfo> = {}, component = PermissionsDropdown) {
  tabs.value = [{ id: 'tab', conversationId: 'chat', sessionId: 'session', engine: 'claude',
    status: 'connected', workspacePermission: undefined, ...overrides } as TabInfo]
  const root = component() as VNode<any>
  const options = new Map<string, Parameters<typeof DropdownOption>[0]>()
  function visit(child: unknown): void {
    if (Array.isArray(child)) return child.forEach(visit)
    if (!child || typeof child !== 'object') return
    const node = child as VNode<any>
    if (node.type === DropdownOption) options.set(node.props.name, node.props)
    else visit(node.props?.children)
  }
  visit(root.props.children)
  return { label: root.props.trigger.props.label, options }
}

beforeEach(() => {
  vi.clearAllMocks()
  activeTabId.value = 'tab'
  jsonlEntriesByTab.value = new Map()
})

const policies = [
  ['ask', 'Manual', 'default'], ['readOnly', 'Plan', 'plan'],
  ['acceptEdits', 'Accept edits', 'acceptEdits'], ['dontAsk', 'Deny on prompt', 'dontAsk'],
  ['bypassPermissions', 'Bypass permissions', 'bypassPermissions'],
] as const

for (const engine of ['claude', 'codex', 'antigravity'] as const) {
  it.each(['connecting', 'connected', 'disconnected'] as const)(`${engine}: default menus show bypass while %s, even without native presets`, status => {
    const state = { engine, status, codexCollaboration: { available: [], selected: 'default' as const } }
    for (const component of [PermissionsDropdown, WorkspaceApprovalsDropdown]) {
      const menu = show(state, component)
      expect(menu.label).toContain('Bypass permissions')
      expect(menu.options.get('Bypass permissions')?.selected).toBe(true)
      expect(menu.options.size).toBeGreaterThanOrEqual(5)
    }
  })
  it.each(policies)(`${engine}: selection %s survives restoration and can return to bypass`, (policy, label, native) => {
    const state = { engine, workspacePermission: policy,
      claudePermissions: { available: ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
        selected: engine === 'antigravity' && ['dontAsk', 'bypassPermissions'].includes(policy) ? 'default' : native } }
    for (const component of [PermissionsDropdown, WorkspaceApprovalsDropdown]) {
      const menu = show(state, component)
      expect(menu.label).toContain(label)
      expect(menu.options.get(label)?.selected).toBe(true)
      menu.options.get('Bypass permissions')!.onClick()
      // The Bridge tools menu changes Bridge approvals only and never restarts the engine.
      expect(api.changePermissionMode).toHaveBeenLastCalledWith('tab', 'bypassPermissions', 'session', ...(component === WorkspaceApprovalsDropdown ? [true] : []))
      // A restored tab receives the same persisted policy as a live tab.
      expect(show({ ...state }, component).label).toBe(menu.label)
      const returned = show({ engine, workspacePermission: 'bypassPermissions' }, component)
      expect(returned.options.get('Bypass permissions')?.selected).toBe(true)
    }
  })
}

it('does not label a restrictive native receipt as full bypass', () => {
  expect(show({ workspacePermission: 'bypassPermissions', claudePermissions: { available: ['default', 'plan'], selected: 'default' } }).label).toBe('Manual')
  expect(show({ workspacePermission: 'readOnly', claudePermissions: { available: ['default'], selected: 'bypassPermissions' } }).label).toBe('Plan')
})

it('offers collaboration separately without an empty permissions menu or sandbox jargon', () => {
  const menu = show({ engine: 'codex', codexCollaboration: { available: ['default', 'plan'], selected: 'default' } })
  menu.options.get('Plan next turn')!.onClick()
  expect(api.changeCodexCollaboration).toHaveBeenCalledWith('tab', 'session', 'plan')
  expect(menu.label).toBe('Bypass permissions')
  expect(menu.options.get('Work on task')?.selected).toBe(true)
  const empty = show({ engine: 'codex', codexCollaboration: { available: [], selected: 'plan' } })
  expect(empty.options.get('Plan next turn')).toMatchObject({ selected: true, disabled: true })
  // Until the engine offers task modes no task mode can be picked: a click would do nothing.
  expect(empty.options.get('Work on task')?.disabled).toBe(true)
  expect(show({ engine: 'codex' }).options.get('Work on task')?.disabled).toBe(true)
  expect(empty.options.get('Bypass permissions')?.selected).toBe(true)
})

it('uses only this engine and conversation history until a native receipt arrives', () => {
  const history = [
    { type: 'permission-mode', permissionMode: 'plan', engine: 'claude', sessionId: 'chat' },
    { type: 'permission-mode', permissionMode: 'default', engine: 'antigravity', sessionId: 'chat' },
    { type: 'permission-mode', permissionMode: 'default', engine: 'claude', sessionId: 'other' },
    { type: 'permission-mode', permissionMode: 'default', engine: 'claude', sessionId: 'chat', isSidechain: true },
  ]
  jsonlEntriesByTab.value = new Map([['tab', history]])
  expect(show().label).toBe('Plan')
  expect(show({ claudePermissions: { available: ['default'], selected: 'bypassPermissions' } }).label).toBe('Bypass permissions')
  expect(show({ engine: 'codex' }).label).toBe('Bypass permissions')
})

describe('both selectors show one effective state', () => {
  const sessionModes = ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions', 'auto']
  const idle = (engine: string) => engine === 'claude' ? 'bypassPermissions' : 'default'
  const scenarios = (engine: 'claude' | 'codex' | 'antigravity') => {
    const native = (selected: string, extra = {}) => engine === 'codex' ? {} : { claudePermissions: { available: sessionModes, selected, ...extra } }
    return [
      ['new chat', {}, 'Bypass permissions'],
      ['old chat reset from an automatic ask', { workspacePermission: 'bypassPermissions',
        permissionSelection: { workspace: 'bypassPermissions', engine: 'bypassPermissions', origin: 'default' }, ...native(idle(engine)) }, 'Bypass permissions'],
      ['manual choice', { workspacePermission: 'acceptEdits', ...native(engine === 'claude' ? 'acceptEdits' : 'acceptEdits') }, 'Accept edits'],
      ['in Plan', { workspacePermission: 'readOnly', ...native('plan') }, 'Plan'],
      ['after leaving Plan', { workspacePermission: 'bypassPermissions', ...native(idle(engine)) }, 'Bypass permissions'],
      ['refused change awaiting retry', { workspacePermission: 'ask', permissionSelection: { workspace: 'ask', engine: 'ask', origin: 'manual' },
        ...native(idle(engine), { reason: 'The chat must be idle at an empty prompt to change its permission mode.' }) }, 'Manual'],
      ...(engine === 'codex' ? [] : [['Console Auto', { workspacePermission: 'bypassPermissions', ...native('auto') }, 'Auto']]),
    ] as [string, Partial<TabInfo>, string][]
  }
  for (const engine of ['claude', 'codex', 'antigravity'] as const) {
    it.each(scenarios(engine))(`${engine}: %s`, (_name, state, label) => {
      const main = show({ engine, ...state })
      const bridgeTools = show({ engine, ...state }, WorkspaceApprovalsDropdown)
      expect(main.label).toBe(label)
      expect(bridgeTools.label).toBe(`Bridge tools: ${label}`)
      const marked = (menu: ReturnType<typeof show>) => [...menu.options].filter(([, o]) => o.selected && o.name !== 'Work on task').map(([name]) => name)
      expect(marked(main)).toEqual([label])
      expect(marked(bridgeTools)).toEqual([label])
      const retry = main.options.get('Retry engine permission change')
      if (state.claudePermissions?.reason) {
        expect(retry?.disabled).toBe(false)
        retry!.onClick()
        expect(api.changePermissionMode).toHaveBeenLastCalledWith('tab', 'ask', 'session')
      } else expect(retry).toBeUndefined()
      // Auto is shown only while the Console has it; it cannot be picked here.
      expect(main.options.get('Auto')?.disabled ?? true).toBe(true)
      expect(main.options.has('Auto')).toBe(label === 'Auto')
    })
  }
})
