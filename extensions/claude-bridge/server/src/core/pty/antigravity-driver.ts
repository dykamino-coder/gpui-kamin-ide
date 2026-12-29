import { antigravityFileCaller } from '../hooks/antigravity-file-caller'
// Antigravity as one of Bridge's engines: what the core may ask of it.
import { ANTIGRAVITY_TERMINAL_COMMANDS } from '@kamin/bridge-contracts/antigravity-chat-commands'
import { observedCapacity } from '../engine/native-capacity'
import { invalidateAntigravityHookPolicy } from '../hooks/antigravity-hooks'
import { antigravityResumeSettings } from './antigravity-command-line'
import { completeAntigravityTranscript } from './antigravity-complete-transcript'
import { antigravityContinuation } from './antigravity-journal'
import { launchAntigravity } from './antigravity-launch'
import { changeAntigravityMode } from './antigravity-mode-control'
import { changeAntigravitySettings, listAntigravityModels } from './antigravity-model-settings'
import { antigravityModelSwitch } from './antigravity-model-switch'
import { antigravityInputGrammar } from './antigravity-permission-mode'
import { forgetAntigravityConversation, hasAntigravityConversation } from './antigravity-saved-conversation'
import { antigravityFirstPrompt } from './antigravity-start'
import {
  prepareSyncedAntigravityConfiguration,
  refreshAntigravityUserConfiguration,
  verifyAntigravityAttach,
} from './antigravity-user-config'
import type { EngineDriver } from './engine-driver'
import { antigravityReattached } from './engine-reattached'
import { launchPermissionModes } from './launch-permission-modes'
import { sessionCliControl } from './session-cli-control'
import { nativeConversationIdentity } from './session-conversation-identity'
import { getSessionInputSnapshot } from './session-input-coordinator'

export const antigravityDriver: EngineDriver = {
  id: 'antigravity',
  reattached: antigravityReattached,
  firstPrompt: antigravityFirstPrompt,
  modelSwitch: antigravityModelSwitch,
  permissionModes: launchPermissionModes,
  inputGrammar: antigravityInputGrammar,
  planModeGateway: changeAntigravityMode,
  terminalCommands: ANTIGRAVITY_TERMINAL_COMMANDS,
  informationCommands: { help: { opensPanel: true, source: 'session-menu' } },
  userConfiguration: {
    invalidate: invalidateAntigravityHookPolicy,
    prepare: prepareSyncedAntigravityConfiguration,
    verifyAttach: verifyAntigravityAttach,
    applyAtIdle: true,
    reloadSkillsCommand: '/skills reload',
    refresh: refreshAntigravityUserConfiguration,
  },
  resume: 'native',
  resumeSettings: antigravityResumeSettings,
  switchTurn: {
    working: (session) => {
      const state = getSessionInputSnapshot(session)
      // The first /mcp panel belongs to Bridge. Interrupting it as an
      // answer cancels tool preparation and waits for a nonexistent turn.
      if (
        state.activeKind === 'preparation' &&
        !state.queuedSubmissions &&
        !state.rawInputDirty &&
        sessionCliControl(session)?.idleBeforeInput()
      )
        return false
      return state.promptObserved && !state.promptReady
    },
    interrupt: (session) => {
      session.onUserInterrupt?.()
      session.pty.write('\x03')
    },
  },
  liveSource: 'transcript',
  get continuation() {
    return antigravityContinuation
  },
  openedNativeId: nativeConversationIdentity,
  // agy's effort is the variant named by its model id (antigravity-models.ts):
  // the model picked for agy carries it, another engine's level does not.
  switchEffort: () => undefined,
  changeSettings: changeAntigravitySettings,
  inPlace: { effort: ['model', 'effort'] },
  typedSettings: {},
  fileCaller: antigravityFileCaller,
  settingsAtIdle: true,
  listModels: listAntigravityModels,
  nativeCapacity: async (model) => ({
    ...observedCapacity('antigravity', model, 'command'),
    // Native resume rejects larger inputs with 400 INVALID_ARGUMENT before a
    // turn (or /compact) can run. This is a request limit, not a model window.
    requestInputLimitTokens: 1_048_576,
  }),
  hasNativeConversation: hasAntigravityConversation,
  completeTranscript: completeAntigravityTranscript,
  prepareSegmentResume: async ({ nativeId, settingsDir }) =>
    !!nativeId && hasAntigravityConversation(settingsDir, nativeId),
  async prepareNativeResume(dir, id) {
    if (!(await hasAntigravityConversation(dir, id))) throw new Error('Antigravity native transcript is unavailable')
  },
  forgetNative: forgetAntigravityConversation,
  launch: launchAntigravity,
}
