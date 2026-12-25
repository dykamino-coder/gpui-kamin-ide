// The whole session context of an engine that does not read Claude's session
// files: the same dynamic prompt a Claude CLI gets (the user's real working
// directory on their machine, the history mirror, their base prompt), the same
// standing rules as the Claude session CLAUDE.md, and the user's synced
// CLAUDE.md / AGENTS.md. One text for every engine; the registry supplies the
// engine's CLI name, settings directory and MCP tool prefix.

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { engineDescriptor } from '../engine/engines'
import { bridgeClaudeMd } from './bridge-default-claude-md'
import { syncedInstructions } from './synced-instructions'
import { buildSystemPrompt } from './system-prompt'
import type { SessionConfig } from '../types/pty'
import { mayHaveSyncedSkills } from './user-config-snapshot'
import { hasWorkspaceSkills } from './host-declaration'

/** The standing rules name Claude's tool server; other engines see Bridge's tools under their own prefix. */
export const CLAUDE_TOOL_PREFIX = 'mcp__user-tools__'

export function sessionInstructions(config: SessionConfig, engine: AgentEngineId, extra: string[] = []): string {
  const engineEntry = engineDescriptor(engine)
  return [
    buildSystemPrompt(config.cwd, config.basePrompt, config.transcriptMirrorDir, config.host),
    bridgeClaudeMd(config.host, engineEntry.runtimeText),
    hasWorkspaceSkills(engine, config.host) &&
    (!config.bearerHash || mayHaveSyncedSkills(config.bearerHash, config.cwd))
      ? 'At the start of a task, use mcp__user-tools__ListWorkspaceSkills to discover synchronized user, project and plugin skills. Read their instructions and resources with mcp__user-tools__Read using the exact returned bridge-component:// file_path. These are Bridge-owned copies: do not use a native file tool on them. A file a skill references that is not among its returned resources (binary or large files) stays on the client machine: read it with mcp__user-tools__Read at the absolute client path from the Bridge sync note in that skill. Follow the applicable skill instructions and normal tool permissions.'
      : '',
    ...extra,
    syncedInstructions(config.bearerHash, config.cwd, engineEntry.capabilities.ruleFiles === 'instructions'),
  ]
    .filter(Boolean)
    .join('\n\n')
    .replaceAll(CLAUDE_TOOL_PREFIX, engineEntry.mcpToolPrefix)
}
