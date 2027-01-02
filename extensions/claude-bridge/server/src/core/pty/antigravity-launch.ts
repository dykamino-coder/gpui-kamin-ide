// Starts one Antigravity chat: agy in a terminal, the parts that follow it,
// and their end when agy exits.
import { randomUUID } from 'node:crypto'
import { AGY_PROMPT_READY, AGY_STARTUP_TIMEOUT_MS } from '../engine/antigravity-cli'
import { withAntigravityUserHooks } from '../hooks/antigravity-hook-gate'
import type { PtySession } from '../types/pty'
import { AntigravityChat } from './antigravity-chat'
import { antigravityCommandLine, type AntigravityCommandLine } from './antigravity-command-line'
import { AntigravityConversation } from './antigravity-conversation'
import { loadAntigravityDefaultModel } from './antigravity-default-model'
import { loadBridgeTools } from './antigravity-first-message'
import { agyProcessStarted } from './antigravity-forget'
import { withViewport } from './pty-viewport'
import { prepareAntigravityHome } from './antigravity-home'
import { AntigravityHookEvents } from './antigravity-hook-events'
import { LateSteer } from './antigravity-late-steer'
import { AGY_PERMISSION_MODES } from './antigravity-launch-modes'
import { controlAntigravityMode, observeAntigravityMode, releaseAntigravityMode } from './antigravity-mode-control'
import { AntigravityModelReadiness } from './antigravity-model-readiness'
import { antigravityInputGrammar } from './antigravity-permission-mode'
import { antigravityPrompt, dismissSurveys, promptSeen } from './antigravity-prompt'
import { holdSchemaFolder, releaseSchemaFolder } from './antigravity-schema-files'
import { ScreenText } from './antigravity-screen-text'
import { watchSignInLinks } from './antigravity-sign-in-check'
import { AntigravityStartGuard } from './antigravity-start-guard'
import { AntigravityStatusLine } from './antigravity-status-line'
import { AntigravityTerminalCommands } from './antigravity-terminal-commands'
import { onAntigravityUsage } from './antigravity-usage'
import { AntigravityUsageRow } from './antigravity-usage-row'
import { prepareAntigravityWorkspace } from './antigravity-workspace'
import { trackChunkStats } from './chunk-stats'
import { devCli, waitForDevCliStartup } from './dev-cli'
import type { EngineLaunch } from './engine-driver'
import { recordInitialSyncedInstructions } from './instruction-note'
import { mcpIdentity } from './mcp-tasks'
import { interactiveSession, spawnInteractivePty, wireInteractiveLifecycle } from './pty-launch'
import { SessionCliControl } from './session-cli-control'
import { prepareAtFirstPrompt } from './session-input-coordinator'
import { attachOutputDebounce, sendToClient } from './session-io'
import { startupStep } from './session-startup'
import { killPtyAndWait } from './session-stop'
import { TerminalInputScreen } from './terminal-input-screen'

export async function launchAntigravity(launch: EngineLaunch): Promise<PtySession> {
  const { config, settingsDir, host, signal } = launch
  await startupStep(signal, 'Waiting for Antigravity', () => waitForDevCliStartup(devCli(), signal))
  const chat = new AntigravityChat(launch, prepareAntigravityHome().appDir)
  const mcpEndpoint = await startupStep(signal, 'Preparing MCP', () => mcpIdentity(launch.tokenId, settingsDir))
  // The usual session token of Bridge (as for Claude): the same route for hooks and MCP.
  const mcpToken = randomUUID()
  const parts = createParts(chat)
  try {
    signal?.throwIfAborted()
    const workspace = await prepareAntigravityWorkspace(chat, mcpEndpoint)
    const line = await antigravityCommandLine(chat, workspace.settings, mcpToken)
    holdSchemaFolder(chat.schemaRoot, launch.sessionId)
    const pty = await startupStep(
      signal,
      'Starting Antigravity',
      () => spawnInteractivePty(launch, line.command, line.args, line.env),
      (late) => late.kill(),
    )
    // agy's shared caches are edited only while no agy runs (antigravity-forget.ts).
    pty.onExit(agyProcessStarted())
    pty.onExit(() => parts.stop())
    const session: PtySession = {
      ...interactiveSession(launch, pty, mcpToken, mcpEndpoint),
      nativeHooks: (event, payload, signal) =>
        withAntigravityUserHooks(session, event, payload, (effective) => parts.hooks.handle(event, effective), signal),
      permissionModes: AGY_PERMISSION_MODES,
    }
    chat.session = session
    recordInitialSyncedInstructions(session, workspace.syncedBaseline)
    connectTerminal(chat, session, parts)
    host.register(session)
    chat.registered = true
    showModel(session, line, parts)
    // The quota is the shared account's: a read made for another chat or the
    // engine card is this chat's news too, or an idle chat keeps an old figure.
    onAntigravityUsage(() => parts.usage.publish(), chat.ended)
    connectOutput(chat, session, parts)
    if (config.resumeConversationId) await parts.conversation.adopt({ conversationId: config.resumeConversationId })
    if (!config.model)
      void loadAntigravityDefaultModel()
        .then((id) => parts.statusLine.defaultModel(id, false))
        .catch(() => chat.diagnostic('default model unavailable'))
    parts.commands.watchJournals()
    parts.onStop(
      parts.screen.subscribe(() => {
        promptSeen(chat, parts.guard, parts.footer)
        parts.commands.screenChanged()
      }),
    )
    parts.modelReadiness.poll(() => {
      if (chat.exited) return
      parts.footer.refresh()
      parts.commands.refresh()
    })
    return session
  } catch (error) {
    const running = !chat.exited && chat.session
    parts.stop()
    if (running) await killPtyAndWait(running)
    if (!chat.registered && launch.ownsSettingsDir) host.cleanupSessionDir(settingsDir)
    throw error
  }
}

type Parts = ReturnType<typeof createParts>

function createParts(chat: AntigravityChat) {
  const screen = new TerminalInputScreen(antigravityInputGrammar)
  const screenText = new ScreenText()
  const lateSteer = new LateSteer(screen, (keys) => chat.session?.pty.write(keys))
  const usage = new AntigravityUsageRow(chat)
  const statusLine = new AntigravityStatusLine(chat, usage)
  const guard = new AntigravityStartGuard(chat)
  const conversation: AntigravityConversation = new AntigravityConversation(chat, {
    navigating: () => commands.navigating,
    // The quota is read again for the conversation agy runs now.
    adopted: () => usage.publish(),
  })
  const commands = new AntigravityTerminalCommands(chat, conversation, screen)
  observeAntigravityMode(chat, screen)
  const footer = antigravityPrompt(chat, guard, screen)
  const hooks = new AntigravityHookEvents(chat, { conversation, usage, statusLine, guard, commands, lateSteer })
  const modelReadiness = new AntigravityModelReadiness()
  const ends: (() => void)[] = []
  const stop = () => {
    chat.end()
    releaseSchemaFolder(chat.schemaRoot, chat.launch.sessionId)
    for (const end of ends.splice(0)) end()
    modelReadiness.close()
    lateSteer.dispose()
    guard.dispose()
    footer.dispose()
    commands.dispose()
    conversation.close()
    if (!chat.session) return
    chat.session.nativeHooks = undefined
    releaseAntigravityMode(chat.session)
  }
  return {
    ...{ screen, screenText, lateSteer, usage, statusLine, guard, conversation, commands, footer, hooks },
    modelReadiness,
    stop,
    onStop: (end: () => void) => void ends.push(end),
  }
}

/** What Bridge writes to agy and when: the chat's queue, commands and keys. */
function connectTerminal(chat: AntigravityChat, session: PtySession, parts: Parts): void {
  const { screen, footer, lateSteer } = parts
  const { pty } = session
  const write = pty.write.bind(pty)
  pty.write = (data) => {
    const text = typeof data === 'string' ? data : data.toString('utf8')
    write(data)
    parts.conversation.identity.input(text)
    lateSteer.input(text)
  }
  trackChunkStats(session, screen.stats)
  controlAntigravityMode(session, (key) => pty.write(key), chat.ended)
  // agy's hooks and status line say when a turn runs, its footer when its prompt takes a line:
  // Bridge queues every message with receipts and types each only then (terminal-delivery.ts).
  chat.control = new SessionCliControl(session, undefined, undefined, {
    holdQueue: true,
    inputScreen: screen,
    steering: { key: lateSteer.key, wait: () => footer.wait(0, true), takeBack: () => lateSteer.takeBack() },
    repaint: () => footer.repaintNow(),
    programStatusApp: 'antigravity',
    promptWait: (since, turnEnded) => {
      const why = footer.wait(since, false, turnEnded)
      return why && `Waiting for Antigravity: ${why}.`
    },
  })
  chat.control.parser.report = (fields) => parts.guard.question(fields)
  parts.onStop(dismissSurveys(chat, screen, write))
  parts.commands.attach()
  session.arrowsNavigate = () => footer.arrowsNavigate()
  session.readPasteRow = () => screen.pasteRow
  session.onUserInterrupt = () => parts.hooks.userInterrupt()
  ;(session as PtySession & { onCustomTitle?: (t: string) => void }).onCustomTitle = (title) => {
    chat.conversation?.transcript.customTitle(title)
  }
  if (chat.launch.config.deferTranscript)
    session.attachTranscript = () => {
      session.attachTranscript = undefined
      parts.conversation.commit()
    }
}

/** Who reads agy's output, and the work at its first prompt. */
function connectOutput(chat: AntigravityChat, session: PtySession, parts: Parts): void {
  const { guard, footer, screenText, commands } = parts
  const { pty } = session
  // It listens BEFORE the output is passed on: a sign-in link never gets into the chat.
  const signInLinks = watchSignInLinks({
    hold: (on) => session.outputDebounce?.hold(on),
    refuse: (trigger) => guard.refuse(trigger),
  })
  const prompt = screenText.next(AGY_PROMPT_READY, AGY_STARTUP_TIMEOUT_MS, chat.ended)
  pty.onData((data) => {
    footer.resize(pty.cols, pty.rows)
    footer.output(data)
    screenText.output(data)
    commands.output(data, pty.cols, pty.rows)
    signInLinks(data)
  })
  prepareAtFirstPrompt(session, (control) =>
    // At 111×8 agy hides even the loaded gateway row of /mcp.
    withViewport(pty, { cols: 120, rows: 40 }, () => loadBridgeTools(chat, guard, screenText, prompt, control)),
  )
  attachOutputDebounce(session)
  wireInteractiveLifecycle(session, chat.launch.host)
}

/** The model variant Bridge chose for the asked effort, and the chat's limits. */
function showModel(
  session: PtySession,
  { selected, requested }: Pick<AntigravityCommandLine, 'selected' | 'requested'>,
  { conversation, usage }: Parts,
): void {
  if (selected)
    sendToClient(session.ws, {
      type: 'session:model-changed',
      sessionId: session.id,
      model: selected,
      effort: requested,
      inPlace: true,
    })
  else if (requested)
    conversation.note('effort', 'info', `Antigravity could not select ${requested} effort; keeping its default.`)
  // A chat that names its model at launch shows its limits at once.
  if (session.model) usage.publish()
}
