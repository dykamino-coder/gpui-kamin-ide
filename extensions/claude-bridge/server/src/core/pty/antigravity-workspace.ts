// The files agy reads in the chat's session directory, its workspace: the
// instructions, the user's synced settings and the Bridge gateway.
import fs from 'node:fs'
import path from 'node:path'
import { config as serverConfig } from '../config'
import { pluginFingerprints } from '../sync/content-identity'
import { userConfigSnapshot } from './user-config-snapshot'
import { withSyncSnapshotLock } from '../sync/lock'
import type { PtySession } from '../types/pty'
import { AGY_MCP_SERVER, type AntigravityChat } from './antigravity-chat'
import { antigravityToolLoading } from './antigravity-eager-tools'
import { writeAntigravitySessionSettings } from './antigravity-home'
import {
  assertAntigravitySnapshot,
  refreshAntigravityUserConfiguration,
  writeLaunchInstructions,
} from './antigravity-user-config'
import { syncedInstructionsBaseline } from './instruction-note'
import { MCP_TOOL_TIMEOUT_MS } from './mcp-call-timeout'
import { startupStep } from './session-startup'

type McpEndpoint = NonNullable<PtySession['mcpEndpoint']>

export interface AntigravityWorkspace {
  /** The file of Bridge's settings for this agy only. */
  settings: string
  /** The synced instructions as they were before this start wrote its own. */
  syncedBaseline: ReturnType<typeof syncedInstructionsBaseline>
}

export async function prepareAntigravityWorkspace(
  chat: AntigravityChat,
  mcpEndpoint: McpEndpoint,
): Promise<AntigravityWorkspace> {
  const { config, settingsDir, signal, sessionId } = chat.launch
  // The context of the session (the person's real path, the gateway, the synced
  // rules) is the same text as for the other engines. agy reads GEMINI.md of the
  // working folder (the CLI's own documentation of rules).
  assertAntigravitySnapshot(config)
  fs.mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
  // Before GEMINI.md and its generation: see syncedInstructionsBaseline.
  const syncedBaseline = syncedInstructionsBaseline(config.bearerHash, config.cwd || '', 'antigravity')
  writeLaunchInstructions(settingsDir, config)
  const { bearerHash } = config
  if (bearerHash)
    await startupStep(signal, 'Syncing Antigravity settings', () =>
      withSyncSnapshotLock(bearerHash, async () => {
        if (chat.launch.pluginsLinked) {
          const { pluginRoot } = userConfigSnapshot(bearerHash, config.cwd)
          chat.launch.pluginsLinked((await pluginFingerprints(pluginRoot)).inputs)
        }
        signal?.throwIfAborted()
        return refreshAntigravityUserConfiguration({
          id: sessionId,
          mcpEndpoint,
          settingsDir,
          bearerHash,
          cwd: config.cwd || '',
          launchConfig: config,
        } as PtySession)
      }),
    )
  writeGateway(chat, mcpEndpoint)
  // The session directory is trusted in them.
  return { settings: writeAntigravitySessionSettings(settingsDir), syncedBaseline }
}

// The session's MCP gateway is a documented workspace file (agy's cwd is the session's folder).
function writeGateway(chat: AntigravityChat, mcpEndpoint: McpEndpoint): void {
  const { config, settingsDir } = chat.launch
  const workspace = path.join(settingsDir, '.agents')
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 })
  // agy silently drops large declarations over budget. Keep specialist
  // and external tools available through its native schema lookup.
  const loading = antigravityToolLoading({
    registeredTools: config.carryRegistrations?.registeredTools ?? [],
    host: config.host,
    engine: 'antigravity',
  })
  chat.diagnostic('gateway tool loading', { eager: loading.eager.join(','), onDemand: loading.onDemand.join(',') })
  const gateway = {
    serverUrl: `http://127.0.0.1:${serverConfig.port}/mcp/${mcpEndpoint.id}`,
    headers: { Authorization: `Bearer ${mcpEndpoint.token}` },
    tools: Object.fromEntries(loading.eager.map((name) => [name, { eager: true }])),
    // agy ends a tool call after 180 s unless the server sets its own
    // limit (mcp_config.json `timeoutSeconds`, documented in agy 1.1.16;
    // 0 means the default): Claude chats' limit instead.
    timeoutSeconds: MCP_TOOL_TIMEOUT_MS / 1000,
  }
  fs.writeFileSync(
    path.join(workspace, 'mcp_config.json'),
    JSON.stringify({ mcpServers: { [AGY_MCP_SERVER]: gateway } }),
    { mode: 0o600 },
  )
}
