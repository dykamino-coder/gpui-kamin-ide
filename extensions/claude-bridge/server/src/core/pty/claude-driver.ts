// What Claude can do and how Bridge runs it (engine-driver.ts).
import { noteSyncedInstructionsUpdated } from './instruction-note'
import { applySyncData } from './session-settings'
import { claudeCallContext, claudeFileCaller } from './claude-call-context'
import { claudeContinuation } from './claude-journal'
import { claudeInputGrammar } from './claude-input-grammar'
import { launchClaude } from './claude-launch'
import { claudeModelAlias, claudeNativeCapacity, listClaudeModels } from './claude-models'
import { claudeModelSwitch } from './claude-model-switch'
import { forgetClaudeMode, retainClaudeMode } from './claude-permissions'
import { claudeResumeSettings } from './claude-resume-settings'
import { changeClaudeSettings } from './claude-turn'
import { currentAccountLimits } from './account-limits'
import type { EngineDriver } from './engine-driver'
import { claudeReattached } from './engine-reattached'
import { claudeRequestFailed } from '../engine/engine-auth'
import { interruptSessionToolCalls } from './mcp-foreground-calls'
import { nativePermissionModes } from './native-permission-modes'
import { sessionCliControl } from './session-cli-control'
import { nativeConversationIdentity } from './session-conversation-identity'
import { getSessionInputSnapshot } from './session-input-coordinator'
import { repairTranscriptForResume } from './session-resume-helpers'
import { ResumeNotFoundError } from './session-resume-not-found'
import { ensureSegmentTranscript } from '../conversation/segment-restore'
import { refreshClaudeClientHooks } from '../hooks/claude-client-hooks'
import { flushHookNotices, queueConfigurationNotice } from '../hooks/hook-notices'
import { warnLog } from '../logging'

/** Claude Code's `--effort` scale (live-switch.ts EFFORT_LEVELS). */
const CLAUDE_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

/** What Claude Code 2.1.354 ran during a turn, each command tried there (CLI_MOD_VERSION pins the CLI). */
const CLAUDE_TURN_COMMANDS: ReadonlySet<string> = new Set(
  (
    'add-dir btw color config cost effort fast help hooks mcp model permissions plugin rename sandbox ' +
    'skills stats status tasks theme usage'
  ).split(' '),
)
export const claudeDriver: EngineDriver = {
  id: 'claude',
  reattached: claudeReattached,
  requestFailed: (error) => claudeRequestFailed(error),
  firstPrompt: null, // its hand-off is bounded by the delivery receipt (cli-submissions.ts)
  modelSwitch: claudeModelSwitch,
  permissionModes: nativePermissionModes,
  inputGrammar: claudeInputGrammar,
  terminalCommands: {
    resume: 'resume',
    continue: 'resume',
    clear: 'clear',
    reset: 'clear',
    new: 'clear',
    compact: 'compact',
  },
  turnCommands: CLAUDE_TURN_COMMANDS,
  sideCommand: 'btw',
  terminalCommandPromptFallback: ['resume', 'clear', 'compact'],
  terminalCommandRequiresArgument: ['resume'],
  informationCommands: {
    help: { opensPanel: true, source: 'session-menu' },
  },
  userConfiguration: {
    pluginsAtLaunch: true,
    reloadSkillsCommand: '/reload-skills',
    retainOnRefreshFailure: true,
    refresh: (session) => {
      if (session.bearerHash) {
        refreshClaudeClientHooks(session)
        applySyncData(session.settingsDir, session.bearerHash, session.cwd, (source, error) =>
          queueConfigurationNotice(session, source, error),
        )
        noteSyncedInstructionsUpdated(session)
        flushHookNotices(session)
      }
    },
  },
  resume: 'native',
  switchTurn: {
    working: (session) => {
      const state = getSessionInputSnapshot(session)
      return state.promptObserved && !state.promptReady
    },
    interrupt: (session) => {
      if (!sessionCliControl(session)?.interrupt()) session.pty.write('\x1b')
      interruptSessionToolCalls(session)
    },
  },
  liveSource: 'proxy',
  fileCaller: claudeFileCaller,
  callContext: claudeCallContext,
  listModels: listClaudeModels,
  sleepingUsage({ model, effort }) {
    const limits = currentAccountLimits()
    if (!limits) return
    return {
      ...limits,
      engine: 'claude',
      model: model ?? null,
      effort: effort ?? null,
      limitsObservedAt: limits.observedAt,
      contextPercent: null,
      contextWindowSize: null,
      autoCompactAt: null,
    }
  },
  nativeCapacity: async (model) => claudeNativeCapacity(model),
  prepareNativeResume: repairTranscriptForResume,
  resumeSettings: claudeResumeSettings,
  launch: launchClaude,
  // A swept Claude transcript comes back from the archive (INC-2026-0054) and
  // is repaired before the CLI reads it; without one the segment continues in
  // a new session that gets the whole conversation.
  async prepareSegmentResume(segment, config) {
    if (!(await ensureSegmentTranscript(segment))) {
      if (config.claudePermissionMode && config.noSpawnOnNotFound) throw new ResumeNotFoundError()
      return false
    }
    await repairTranscriptForResume(segment.settingsDir, segment.nativeId!)
    return true
  },
  // The other engines' turns are written into its own transcript while it
  // does not run (claude-journal.ts).
  continuation: claudeContinuation,
  openedNativeId: nativeConversationIdentity,
  // A codex-only level such as `minimal` has no Claude `--effort`: Claude
  // starts on its default then.
  switchEffort: (effort) => (CLAUDE_EFFORTS.has(effort) ? effort : undefined),
  changeSettings: changeClaudeSettings,
  // A pick restarts the CLI; one restart at idle, never mid-turn (deferred-settings.ts).
  settingsAtIdle: true,
  typedSettings: { modelAlias: claudeModelAlias, autoEffort: true },
  // The first engine switch assigns a new logical chat id. The chat's Claude
  // mode must survive returning to another native segment, including a cold
  // resume.
  conversationAssigned(session, conversationId) {
    const mode = session.launchConfig?.claudePermissionMode
    if (mode) retainClaudeMode(session, mode, conversationId)
  },
  forgetConversation(tokenId, conversationId) {
    try {
      forgetClaudeMode(tokenId, conversationId)
    } catch {
      warnLog('Could not remove the saved Claude permission mode for the deleted conversation')
    }
  },
}
