// The whole session context of an engine that does not read Claude's session
// files: the same dynamic prompt a Claude CLI gets (the user's real working
// directory on their machine, the history mirror, their base prompt), the same
// standing rules as the Claude session CLAUDE.md, and the user's synced
// CLAUDE.md / AGENTS.md. One text for every engine; the registry supplies the
// engine's CLI name, settings directory and MCP tool names.

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { engineDescriptor } from '../engine/engines'
import { bridgeClaudeMd } from './bridge-default-claude-md'
import { syncedInstructions } from './synced-instructions'
import { buildSystemPrompt } from './system-prompt'
import type { SessionConfig } from '../types/pty'
import { mayHaveSyncedSkills } from './user-config-snapshot'
import { WORKSPACE_SKILLS_GUIDANCE } from './session-tool-guidance'
import { hasWorkspaceSkills } from './host-declaration'

export function sessionInstructions(config: SessionConfig, engine: AgentEngineId, extra: string[] = []): string {
  const engineEntry = engineDescriptor(engine)
  // The standing rules name Claude's tool server; other engines see Bridge's tools by their own names.
  const parts = [
    buildSystemPrompt(config.cwd, config.basePrompt, config.transcriptMirrorDir, config.host),
    bridgeClaudeMd(config.host, engineEntry.runtimeText),
    hasWorkspaceSkills(engine, config.host) &&
    (!config.bearerHash || mayHaveSyncedSkills(config.bearerHash, config.cwd))
      ? WORKSPACE_SKILLS_GUIDANCE.text
      : '',
    ...extra,
    syncedInstructions(config.bearerHash, config.cwd, engine),
  ]
  return engineEntry.mcpTool.fromClaude(parts.filter(Boolean).join('\n\n'))
}
