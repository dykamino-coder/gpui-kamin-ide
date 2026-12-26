import { describe, expect, it } from 'vitest'
import { MCP_TOOLS } from '@kamin/bridge-contracts/mcp-tools'
import { WORKSPACE_SKILLS_TOOL } from './host-declaration'
import { PROJECT_SESSION_TOOLS } from '../project-sessions/tools'
import { advertisedTool } from './mcp-session-catalog'

const marked = (tools: readonly object[]) =>
  tools
    .filter((tool) => (tool as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint === true)
    .map((tool) => (tool as { name: string }).name)
    .sort()

describe('the gateway read-only mark', () => {
  // Plan mode runs exactly these tools (antigravity-launch.ts PreToolUse). A new
  // tool marked read-only changes what plan allows: add it here deliberately.
  it('marks exactly the tools that only read', () => {
    expect(marked([...MCP_TOOLS, WORKSPACE_SKILLS_TOOL, ...PROJECT_SESSION_TOOLS])).toEqual(
      [
        'AskUserQuestion',
        'BashOutput',
        'BridgeExtensions',
        'Glob',
        'Grep',
        'ListWorkspaceSkills',
        'LspDefinition',
        'LspDiagnostics',
        'LspHover',
        'LspReferences',
        'PushNotification',
        'Read',
        'ShowWidget',
        'TodoList',
        'TodoWrite',
        'WebFetch',
        'project_session_brief',
        'project_session_outline',
        'project_session_raw',
        'project_session_read',
        'project_session_search',
        'project_session_subagents',
        'project_sessions_list',
      ].sort(),
    )
  })

  it('stays inside the gateway: tools/list announces no read-only hint', () => {
    for (const tool of [...MCP_TOOLS, WORKSPACE_SKILLS_TOOL, ...PROJECT_SESSION_TOOLS]) {
      const listed = advertisedTool(tool) as { annotations?: Record<string, unknown> }
      expect(listed.annotations?.readOnlyHint).toBeUndefined()
      expect((listed as { name: string }).name).toBe(tool.name)
    }
    // Other annotations are announced as they are.
    expect(advertisedTool({ name: 'x', annotations: { readOnlyHint: true, title: 'X' } })).toEqual({
      name: 'x',
      annotations: { title: 'X' },
    })
  })
})
