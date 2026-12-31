// What all interactive CLIs share at a start; the settings and the source of the stream belong to the driver.
import { startupStep } from './session-startup'
import type { IPty } from 'node-pty'
import type { EngineLaunch, EngineSessionHost } from './engine-driver'
import type { PtySession } from '../types/pty'
import { eventBus } from '../events/bus'
import { lifecycleLog } from '../logging/lifecycle'
import { loadNodePty, ownPty } from './pty-lifetime'

export async function spawnInteractivePty(
  launch: EngineLaunch,
  command: string,
  args: string[],
  env: Record<string, string>,
): Promise<IPty> {
  const nodePty = await startupStep(launch.signal, 'Loading PTY runtime', loadNodePty)
  launch.signal?.throwIfAborted()
  return ownPty(
    nodePty.spawn(command, args, {
      name: 'xterm-256color',
      cols: launch.config.cols ?? 120,
      rows: launch.config.rows ?? 40,
      cwd: launch.settingsDir,
      env,
    }),
  )
}

export function interactiveSession(
  launch: Pick<EngineLaunch, 'sessionId' | 'ws' | 'userName' | 'tokenId' | 'settingsDir' | 'config' | 'resumeNotFound'>,
  pty: IPty,
  mcpToken: string,
  mcpEndpoint: PtySession['mcpEndpoint'],
): PtySession {
  const { config } = launch
  return {
    id: launch.sessionId,
    pty,
    ws: launch.ws,
    userName: launch.userName,
    tokenId: launch.tokenId,
    settingsDir: launch.settingsDir,
    cwd: config.cwd || '',
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    mcpCallCount: 0,
    inputCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    contextTokens: 0,
    totalTokens: 0,
    mcpLog: [],
    mcpInitialized: false,
    mcpLastError: null,
    mcpToken,
    mcpEndpoint,
    outputBuffer: [],
    outputBufferBytes: 0,
    lastResizeAt: Date.now(),
    consoleShrunk: false,
    host: config.host,
    registeredTools: config.carryRegistrations?.registeredTools ?? [],
    registeredResources: config.carryRegistrations?.registeredResources ?? [],
    registeredResourceTemplates: config.carryRegistrations?.registeredResourceTemplates ?? [],
    registeredPrompts: config.carryRegistrations?.registeredPrompts ?? [],
    cliConversationId: config.resumeConversationId || null,
    isSubAgent: config.isSubAgent || false,
    parentSessionId: config.parentSessionId || null,
    childSessions: [],
    pendingElicitations: new Map(),
    sessionTitle: null,
    isRestarting: false,
    effort: config.effort ?? null,
    model: config.model ?? null,
    bearerHash: config.bearerHash,
    streamProtocol: config.protocolVersion ?? 0,
    resumeNotFound: launch.resumeNotFound,
    ...(config.conversation ? { conversation: config.conversation } : {}),
    launchConfig: { ...config, carryRegistrations: undefined },
  }
}

// The driver decides when its session is ready. Subscribe before publishing it.
// A virtual terminal owns a binding even when a replacement takes over the chat.
// Native terminals release their resources on their own exit listeners.
export function wireInteractiveLifecycle(
  session: PtySession,
  host: Pick<EngineSessionHost, 'finalizeExit'>,
  virtualBinding?: { dispose(): void },
): void {
  session.pty.onExit(({ exitCode }) => {
    // Replacement suppresses the chat's finalizer, never the process exit.
    lifecycleLog('pty_exit', { sessionId: session.id, exitCode, suppressed: session.isRestarting })
    session.state = 'exited'
    virtualBinding?.dispose()
    if (!session.isRestarting) host.finalizeExit(session.id, exitCode)
  })
  eventBus.emit('session:created', {
    sessionId: session.id,
    // Keep the dashboard's existing payload for each terminal type.
    ...(virtualBinding ? { engine: session.engine } : {}),
    tokenId: session.tokenId,
    userName: session.userName,
    cwd: session.cwd,
    state: 'running',
    createdAt: session.createdAt.toISOString(),
    lastActivityAt: session.lastActivityAt.toISOString(),
    mcpCallCount: 0,
    inputCount: 0,
  })
}
