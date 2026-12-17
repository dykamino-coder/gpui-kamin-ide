import fs from 'node:fs'
import { expect, it, vi } from 'vitest'
import { CLIENT_TOOLS, clientTool, toolsForRoute } from '@kamin/bridge-contracts/client-tools'
import { MCP_TOOL_NAMES, NATIVE_REPLACED_TOOL_NAMES } from '../../../../server/src/core/pty/mcp-tools-defs'
import { GATEWAY_PLAN_TOOLS } from '../../../../server/src/core/pty/plan-tool-definitions'
import { getRegisteredTools } from '@kamin/bridge-host/main/mcp/tool-registry'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import { rewritePluginMcpMatchers } from '@kamin/bridge-host/main/sync/plugin-snapshot'

vi.mock('vscode', () => ({}))

it('accounts for every handler and gateway schema exactly once', () => {
  expect(getRegisteredTools().sort()).toEqual(Object.keys(CLIENT_TOOLS).sort())
  expect([...MCP_TOOL_NAMES].sort()).toEqual([...toolsForRoute('replacement'), ...toolsForRoute('bridge')].sort())
  expect([...NATIVE_REPLACED_TOOL_NAMES].sort()).toEqual(toolsForRoute('replacement').sort())
  expect(GATEWAY_PLAN_TOOLS.map(tool => tool.name).sort()).toEqual(toolsForRoute('plan').sort())
  expect(toolsForRoute('native-search')).toEqual(['ToolSearch'])
  expect(toolsForRoute('skills')).toEqual(['ListWorkspaceSkills'])
})

it('qualifies only bridge-only tool names in plugin hooks, including previews', () => {
  const matcher = 'Read|preview_mount|TodoList|mcp__user-tools__preview_update|preview_unmount'
  const hooks = rewritePluginMcpMatchers('test', { PreToolUse: [{ matcher, hooks: [] }] })
  expect(hooks.PreToolUse).toMatchObject([{
    matcher: 'Read|mcp__user-tools__preview_mount|mcp__user-tools__TodoList|mcp__user-tools__preview_update|mcp__user-tools__preview_unmount',
  }])
})

it('uses explicit categories without silently relaxing approval for previously unclassified tools', () => {
  const read = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce('{"rules":{}}')
  const manager = new PermissionManager()
  read.mockRestore()
  for (const name of getRegisteredTools()) expect(manager.getToolCategory(name), name).toBe(clientTool(name)?.category)
  for (const name of ['preview_mount', 'LspHover', 'TodoList', 'PushNotification', 'ExitWorktree', 'PowerShell', 'constructor']) {
    expect(manager.checkPermission(name, {}, true), name).toBe('ask')
  }
  expect(clientTool('__proto__')).toBeUndefined()
})
