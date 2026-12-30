// Starts the Claude CLI: its settings and CLAUDE.md, the synced user data, the
// environment, the live answer, the mod transport, the process itself and what
// watches it (transcript, status line, exit). The CLI writes its own transcript.
import { finishClaudeAnswer } from './claude-unfinished'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { PtySession } from '../types/pty'
import { claudeToolSchemaEnv, DEFAULT_SESSION_MODEL } from '../config'
import { CliHandlerConditions, hasCliHandlerConditions } from '../hooks/cli-handler-conditions'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/command-relay'
import { BASH_HOME_ENV } from '../hooks/hook-environment'
import { queueConfigurationNotice } from '../hooks/hook-notices'
import { debugLog, warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { createProxyUsageRecorder } from '../stats/proxy-usage'
import { withSyncSnapshotLock } from '../sync/lock'
import { attachClaudeCommandReceipts } from './claude-command-receipts'
import { carryHeldNotices } from './claude-held-notices'
import { attachClaudeInputControl } from './claude-input-control'
import { startLiveStream, type LiveStream } from './claude-live-stream'
import { noteLaunchedClaudeMode } from './claude-permissions'
import { keepClaudeChoices, keepClaudeMode, resolveResumeSettings } from './claude-resume-settings'
import { createCliModTransport } from './cli-mod-start'
import { CLI_MOD_PLUGIN } from './cli-mod-transport'
import { devCli, waitForDevCliStartup } from './dev-cli'
import type { EngineLaunch } from './engine-driver'
import { recordInitialSyncedInstructions, syncedInstructionsBaseline } from './instruction-note'
import { mcpIdentity } from './mcp-tasks'
import { interactiveSession, spawnInteractivePty, wireInteractiveLifecycle } from './pty-launch'
import { buildSessionEnv } from './session-env'
import { attachOutputDebounce, attachStartupAutoResponder } from './session-io'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { buildSessionClaudeArgs } from './session-plugin-args'
import { linkSessionPlugins } from './session-plugin-generation'
import { applySyncData, writeSessionClaudeMd, writeSessionSettings } from './session-settings'
import { startupStep } from './session-startup'
import { watchSessionStatusLine } from './session-statusline'

type CliMod = Awaited<ReturnType<typeof createCliModTransport>>
type UsageRecorder = ReturnType<typeof createProxyUsageRecorder>

/** The person's skills, agents, CLAUDE.md and project files, as last synced. */
async function applyUserData({ config, sessionId, settingsDir, signal, pluginsLinked }: EngineLaunch): Promise<void> {
  const owner = config.bearerHash
  if (!owner) return
  await startupStep(signal, 'Syncing Claude settings', () =>
    withSyncSnapshotLock(owner, async () => {
      signal?.throwIfAborted()
      const reject = (source: string, error: unknown) => queueConfigurationNotice({ id: sessionId }, source, error)
      applySyncData(settingsDir, owner, config.cwd, reject)
      try {
        const generation = await linkSessionPlugins(settingsDir, owner, config.cwd)
        pluginsLinked?.(generation)
      } catch (error) {
        reject('plugins', error)
      }
    }),
  )
}

/** The channel of Bridge's own module inside the CLI. */
async function startCliMod(
  { config, sessionId, settingsDir, signal }: EngineLaunch,
  command: string,
  prefix: string[],
  env: Record<string, string>,
): Promise<CliMod> {
  const cliMod = await startupStep(
    signal,
    'Starting CLI transport',
    () => createCliModTransport(sessionId, { command, prefix, env }),
    (transport) => transport?.dispose(),
  )
  if (!cliMod) return cliMod
  env.BRIDGE_CLI_MOD_SOCKET = cliMod.socketPath
  env.BRIDGE_CLI_MOD_SESSION = sessionId
  if (hasCliHandlerConditions(sessionId)) {
    cliMod.hookConditions = new CliHandlerConditions(
      sessionId,
      path.join(settingsDir, '.claude', 'settings.local.json'),
      { cwd: config.cwd || config.host?.home, home: config.host?.home, bashHome: env[BASH_HOME_ENV] },
    )
    env.BRIDGE_CLI_MOD_HOOK_CONDITIONS = '1'
  }
  return cliMod
}

function watchTranscript({ config, host }: EngineLaunch, session: PtySession, usage: UsageRecorder): void {
  // A resumed chat's file is older than this launch.
  const startTime = config.resumeConversationId ? 0 : Date.now()
  attachSessionJsonlWatcher(session, config, startTime, {
    recordCompactLink: (oldId, newId) => {
      host.recordCompactLink(oldId, newId)
      keepClaudeMode(session, newId)
    },
    onConversationId: (conversationId, separate) => {
      usage.bind(conversationId)
      keepClaudeChoices(session, conversationId)
      // The first stored turn makes this an ordinary resumable chat; so does /clear.
      if (separate || session.launchConfig?.pristineClaudeId) keepClaudeMode(session)
    },
  })
}

function logCreated(
  { config, requestedResumeId, resumeNotFound, settingsDirSource }: EngineLaunch,
  session: PtySession,
) {
  const resumed = config.resumeConversationId
  lifecycleLog('session_create', {
    sessionId: session.id,
    isSubAgent: Boolean(session.isSubAgent),
    resumeRequested: Boolean(requestedResumeId),
    resumeConversationId: requestedResumeId,
    // The end of the compaction chain, when it is not the requested one.
    resolvedConversationId: resumed && resumed !== requestedResumeId ? resumed : undefined,
    resumeNotFound,
    settingsDirFound: settingsDirSource === 'found' || settingsDirSource === 'reuse',
    settingsDirSource,
  })
}

/** Starts `claude` with the session's own settings. */
export async function launchClaude(launch: EngineLaunch): Promise<PtySession> {
  const { userName, tokenId, config, sessionId, settingsDir, host, signal } = launch
  const developmentCli = devCli()
  if (developmentCli?.startupDelay)
    await startupStep(signal, 'Waiting for Claude', () => waitForDevCliStartup(developmentCli, signal))
  resolveResumeSettings(launch)
  /** The session's secret for the MCP endpoint and the hook relay. */
  const mcpToken = randomUUID()
  // A file of this CLI alone: another resume may rewrite the shared folder while
  // this process still reads it, and large hooks do not fit the command line.
  const cliSettingsFile = path.join(settingsDir, `.bridge-hooks-${sessionId}.json`)
  const removeCliSettings = () => fs.rmSync(cliSettingsFile, { force: true })
  let pty: PtySession['pty'] | undefined
  let cliMod: CliMod
  let streamingProxy: LiveStream | undefined
  let registered = false
  try {
    fs.mkdirSync(settingsDir, { recursive: true })
    const mcpEndpoint = await startupStep(signal, 'Preparing MCP', () => mcpIdentity(tokenId, settingsDir))
    const { bearerHash, cwd } = config
    const settings = writeSessionSettings(sessionId, settingsDir, mcpToken, cwd, bearerHash, mcpEndpoint, config)
    // Before the files: see syncedInstructionsBaseline.
    const syncedBaseline = syncedInstructionsBaseline(bearerHash, cwd || '', 'claude')
    writeSessionClaudeMd(settingsDir, config.host)
    await applyUserData(launch)
    signal?.throwIfAborted()
    debugLog('Creating PTY session', { sessionId, userName, cwd })

    // The relay's secret goes in the environment, never in a hook's command line.
    const env = { ...buildSessionEnv(), ...claudeToolSchemaEnv(), [HOOK_RELAY_TOKEN_ENV]: mcpToken }
    const usage = createProxyUsageRecorder({ tokenId, userName }, (err) =>
      warnLog('Proxy usage accounting failed', { error: String(err) }),
    )
    if (config.resumeConversationId) usage.bind(config.resumeConversationId)
    streamingProxy = await startLiveStream(launch, {
      env,
      developmentCli,
      session: () => session,
      onUsage: usage.record,
      compaction: () => cliMod?.compaction,
    })
    signal?.throwIfAborted()

    const command = developmentCli?.command ?? (process.platform === 'win32' ? 'claude.cmd' : 'claude')
    const prefix = developmentCli?.prefix ?? []
    cliMod = await startCliMod(launch, command, prefix, env)
    fs.writeFileSync(cliSettingsFile, settings, { mode: 0o600, flag: 'wx' })
    const args = buildSessionClaudeArgs(config, settingsDir, cliSettingsFile)
    if (cliMod) args.push('--plugin-dir', cliMod.hookConditions ? cliMod.conditionsPlugin() : CLI_MOD_PLUGIN)
    // Its folder is settingsDir: files are read and written on the person's machine, through MCP.
    pty = await spawnInteractivePty(launch, command, [...prefix, ...args], env)
    pty.onExit(removeCliSettings)

    const session: PtySession = {
      ...interactiveSession(launch, pty, mcpToken, mcpEndpoint),
      effort: config.effort || 'high',
      model: config.model || DEFAULT_SESSION_MODEL,
      streamingProxy,
    }
    recordInitialSyncedInstructions(session, syncedBaseline)
    carryHeldNotices(session, config.resumeConversationId)

    const inputScreen = attachClaudeInputControl(session, cliMod)
    pty.onExit(() => cliMod?.dispose()) // after the queue settled what the CLI never claimed
    noteLaunchedClaudeMode(session, args)
    host.register(session)
    registered = true
    attachClaudeCommandReceipts(session, inputScreen)
    // Startup questions: trust of the folder and the old choice of the effort.
    if (!config.claudePermissionMode || config.claudePermissionMode === 'bypassPermissions')
      attachStartupAutoResponder(session)
    attachOutputDebounce(session)
    watchTranscript(launch, session, usage)
    session.statusLineWatcher = watchSessionStatusLine(session, path.join(settingsDir, '.claude'))
    pty.onExit(() => finishClaudeAnswer(session))
    wireInteractiveLifecycle(launch, session)
    logCreated(launch, session)
    debugLog('PTY session created', { sessionId, pid: pty.pid })
    return session
  } catch (err) {
    if (registered) throw err // What is registered belongs to createSession's cleanup.
    // Until then everything belongs to this launch.
    pty?.kill()
    cliMod?.dispose()
    removeCliSettings()
    void streamingProxy?.stop().catch(() => {})
    if (launch.ownsSettingsDir) host.cleanupSessionDir(settingsDir)
    throw err
  }
}
