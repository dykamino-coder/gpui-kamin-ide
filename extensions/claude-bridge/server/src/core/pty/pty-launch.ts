// Общая механика интерактивных CLI; настройки и источник потока принадлежат драйверу.
import type { IPty } from 'node-pty'
import type { EngineLaunch } from './engine-driver'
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
  const nodePty = await loadNodePty()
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
  launch: EngineLaunch,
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

export function wireInteractiveLifecycle(launch: EngineLaunch, session: PtySession): void {
  wireInteractiveExit(launch, session)
  announceInteractiveSession(session)
}

/** Install before fallible watcher setup so failed launches still release admission. */
export function wireInteractiveExit(launch: EngineLaunch, session: PtySession): void {
  session.pty.onExit(({ exitCode }) => {
    lifecycleLog('pty_exit', { sessionId: session.id, exitCode, suppressed: session.isRestarting })
    if (session.isRestarting) return
    session.state = 'exited'
    launch.host.finalizeExit(session.id, exitCode)
  })
}

export function announceInteractiveSession(session: PtySession): void {
  eventBus.emit('session:created', {
    sessionId: session.id,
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
