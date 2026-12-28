// How agy is started for a chat: its model with the effort, its permission
// mode, the conversation it continues, and its environment.
import fs from 'node:fs'
import { autoCompactThreshold } from '@kamin/bridge-contracts/auto-compact'
import { config as serverConfig } from '../config'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/command-relay'
import { antigravityProcess, cachedAntigravityModels, loadAntigravityModels } from './antigravity-catalog'
import type { AntigravityChat } from './antigravity-chat'
import { loadAntigravityDefaultModel } from './antigravity-default-model'
import { AGY_HOOK_BASE_ENV } from './antigravity-home'
import { repairAntigravityJournal } from './antigravity-journal-repair'
import { AGY_PERMISSION_MODES, interactiveModeFlags } from './antigravity-launch-modes'
import { AGY_EFFORTS, agyEffortOf, agyVariant } from './antigravity-models'
import { knownAgyWindow } from './antigravity-usage-row'
import type { ResumeSettings } from './engine-driver'
import { modelForResumeWithSelection } from './model-selection'
import { restoredEngineMode } from './permission-selections'
import { cliDebugLogPath } from './session-plugin-args'
import { lastModelEntryFromJsonlTail } from './session-resume-helpers'
import { startupStep } from './session-startup'

/** agy 1.5.20's compaction override: a token count, `800K` or a percentage. */
const AGY_AUTO_COMPACT_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE'

export interface AntigravityCommandLine {
  command: string
  args: string[]
  env: ReturnType<typeof antigravityProcess>['env']
  /** The effort asked for apart from the model, and the model variant it chose, if any. */
  requested: string | undefined
  selected: string | null
}

export async function antigravityCommandLine(
  chat: AntigravityChat,
  settings: string,
  mcpToken: string,
): Promise<AntigravityCommandLine> {
  const { config, settingsDir, sessionId } = chat.launch
  const cli = antigravityProcess()
  const { env } = cli
  env[HOOK_RELAY_TOKEN_ENV] = mcpToken
  env[AGY_HOOK_BASE_ENV] = `http://127.0.0.1:${serverConfig.port}/api/hooks/${encodeURIComponent(sessionId)}`
  restoreModel(chat)
  const { requested, selected } = await chooseVariant(chat)
  // Bridge's compaction policy (auto-compact.ts): agy compacts at the same
  // token count as Claude chats. agy 1.5.20 takes a token count here and
  // shows it in /context and /model ("Auto-compact at N tokens (overridden
  // by AGY_CLI_AUTO_COMPACT_OVERRIDE=N)"); unset, its server default applies.
  chat.compactAt = autoCompactThreshold(knownAgyWindow(config.model))
  env[AGY_AUTO_COMPACT_ENV] = String(chat.compactAt)
  config.effort = config.model ? agyEffortOf(config.model)?.level : undefined
  restoreMode(chat)
  const extra = config.extraArgs ?? []
  const args: string[] = ['--settings', settings, ...interactiveModeFlags(config.permissionMode, extra)]
  if (config.model) args.push('--model', config.model)
  if (config.resumeConversationId) {
    // Every CLI start on an existing conversation (resume, wake, restart):
    // repair earlier imports before agy reads them, not only on new delivery.
    await repairAntigravityJournal(config.resumeConversationId)
    args.push('--conversation', config.resumeConversationId)
  }
  // Only this process's log can identify a zero-history rewind's new root.
  fs.writeFileSync(cliDebugLogPath(settingsDir), '', { mode: 0o600 })
  // agy 1.6 otherwise shares a server across launches: a Bridge chat owns its settings and environment.
  args.push('--no-server', '--log-file', cliDebugLogPath(settingsDir), ...extra)
  return { command: cli.command, args: [...cli.prefix, ...args], env, requested, selected }
}

/** A resumed chat runs its own model (a wake, a server restart, a
 *  reconnect: the client's resume names none), by the rule Claude chats
 *  follow: the model last picked in it, or the one that answered after
 *  that pick. Its id names the effort variant, so the level comes back too. */
export function antigravityResumeSettings(settingsDir: string, nativeId: string): ResumeSettings {
  const answered = lastModelEntryFromJsonlTail(nativeTranscriptPath({ settingsDir, nativeId })!, 'antigravity')
  const model = modelForResumeWithSelection(nativeId, answered) ?? undefined
  return { model, effort: model && agyEffortOf(model)?.level }
}

function restoreModel(chat: AntigravityChat): void {
  const { config, settingsDir } = chat.launch
  const { resumeConversationId: nativeId } = config
  if (!config.model && nativeId) config.model = antigravityResumeSettings(settingsDir, nativeId).model
}

/** Never type /effort into a starting terminal: its tail can reach the model as the first message. A level asked
 *  for a model id naming none (agy's default, or a family) picks its variant here; agy would run its default level. */
async function chooseVariant(chat: AntigravityChat): Promise<Pick<AntigravityCommandLine, 'requested' | 'selected'>> {
  const { config, signal } = chat.launch
  // ModelReadiness rechecks the footer after loading. Only the default needs
  // the catalog before the first status line to identify its effort variants.
  const catalog = loadAntigravityModels().catch(() => {
    if (!chat.exited) chat.diagnostic('model catalog unavailable')
  })
  const levels: readonly (string | undefined)[] = AGY_EFFORTS
  const requested = !agyEffortOf(config.model ?? '') && levels.includes(config.effort) ? config.effort : undefined
  const base =
    requested &&
    (config.model ??
      (await startupStep(signal, 'Loading Antigravity default', () =>
        loadAntigravityDefaultModel().catch(() => undefined),
      )))
  if (!config.model || requested) await startupStep(signal, 'Loading Antigravity models', () => catalog)
  signal?.throwIfAborted()
  const selected = base && requested ? agyVariant(cachedAntigravityModels() ?? [], base, requested) : null
  if (selected) config.model = selected
  return { requested, selected }
}

/** A resumed conversation runs the permission mode last picked in it. */
function restoreMode(chat: AntigravityChat): void {
  const { config, settingsDir, tokenId, host } = chat.launch
  if (config.permissionMode || !config.resumeConversationId) return
  config.permissionMode = restoredEngineMode(
    tokenId,
    config.resumeConversationId,
    settingsDir,
    host.followCompactLinks,
    AGY_PERMISSION_MODES,
  )
}
