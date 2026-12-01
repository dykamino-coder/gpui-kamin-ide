// The whole session context of an engine that does not read Claude's session
// files: the same dynamic prompt a Claude CLI gets (the user's real working
// directory on their machine, the history mirror, their base prompt), the same
// standing rules as the Claude session CLAUDE.md, and the user's synced
// CLAUDE.md / AGENTS.md. One text for every engine; the registry supplies the
// engine's CLI name, settings directory and MCP tool prefix.

import type { AgentEngineId } from '../../shared/agent-events'
import { engineDescriptor } from '../engine/engines'
import { bridgeClaudeMd } from './bridge-default-claude-md'
import { syncedInstructions } from './synced-instructions'
import { buildSystemPrompt } from './system-prompt'
import type { SessionConfig } from './types'

/** The standing rules name Claude's tool server; other engines see Bridge's tools under their own prefix. */
const CLAUDE_TOOL_PREFIX = 'mcp__user-tools__'

export function sessionInstructions(config: SessionConfig, engine: AgentEngineId, extra: string[] = []): string {
  const engineEntry = engineDescriptor(engine)
  return [
    buildSystemPrompt(config.cwd, config.basePrompt, config.transcriptMirrorDir, config.host),
    bridgeClaudeMd(config.host, engineEntry.runtimeText),
    ...extra,
    syncedInstructions(config.bearerHash, config.cwd),
  ]
    .filter(Boolean)
    .join('\n\n')
    .replaceAll(CLAUDE_TOOL_PREFIX, engineEntry.mcpToolPrefix)
}
