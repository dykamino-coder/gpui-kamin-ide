import { codexPlanUsage } from './session-codex-usage'
import { codexReattached } from './engine-reattached'
import { codexCallContext, codexToolLimit } from './codex-tool-limit'
// ============================================================================

import fs from 'node:fs'
import { codexRuntime } from '../codex/codex-runtime'
import { unknownCapacity } from '../engine/native-capacity'
import { HOOK_SYNC_ERROR, refreshCodexToolHooks, registerCodexToolHooks } from '../hooks/codex-tool-hooks'
import { restartSegmentFresh } from '../conversation/segment-restore'
import { codexContinuation } from './codex-continuation'
import { forgetCodexThread } from './codex-forget'
import { classifyCodexError } from '../codex/codex-errors'
import type { EngineDriver, EngineModelCatalog } from './engine-driver'
import { codexModelSwitch } from './codex-model-switch'

/** The GPT list and whether this server's codex can run chats (installed,
 *  started, its ChatGPT account signed in). */
async function codexModelCatalog(): Promise<EngineModelCatalog> {
  const runtime = codexRuntime()
  const availability = await runtime.availability()
  if (!availability.available) return { models: [], unavailable: availability.reason }
  try {
    const [models, account] = await Promise.all([runtime.models.list(), runtime.account.status()])
    const signedOut = account.loggedIn
      ? null
      : (account.error?.message ?? 'ChatGPT is not signed in. An administrator signs in from the Bridge dashboard.')
    return { models, signedOut }
  } catch (error) {
    // Thrown, not answered with an empty list: the selector path then sends the
    // last list the server read with the error (model-names.ts), so a failed
    // read does not empty the ChatGPT menu.
    throw new Error(classifyCodexError((error as Error).message).message, { cause: error })
  }
}
import { choiceUnavailable, codexBinding, prepareCodexChoice } from './codex-bindings'
import { choiceFile, codexResumeSettings } from './codex-choice'
import { codexEffort } from './codex-effort'
import { codexModel, effectiveEffort } from './codex-session-context'
import { codexTranscriptPath } from './codex-transcript-state'
import { createCodexSession } from './session-codex'

export const codexDriver: EngineDriver = {
  id: 'codex',
  reattached: codexReattached,
  sleepingUsage({ model, effort }) {
    const limits = codexRuntime().account.knownLimits()
    return limits ? codexPlanUsage(limits, model ?? null, effort ?? null) : undefined
  },
  // `launch` resolves once the app-server answered: no message waits for a prompt.
  firstPrompt: null,
  modelSwitch: codexModelSwitch,
  informationCommands: {
    help: { opensPanel: true, source: 'session-menu' },
  },
  userConfiguration: { refresh: registerCodexToolHooks },
  toolLimit: codexToolLimit,
  fileCaller: (_session, params) => {
    const id = (params as { _meta?: { threadId?: unknown } })?._meta?.threadId
    return typeof id === 'string' ? id : undefined
  },
  callContext: codexCallContext,
  // A reattaching host must have synchronized its workspace hooks; the live
  // thread then reloads them under the host's hook protocol.
  reattach: async (session, config) => {
    try {
      if (config.hookSyncFailed) throw new Error(HOOK_SYNC_ERROR)
      await refreshCodexToolHooks(session, undefined, config.codexHookProtocol)
    } catch {
      throw new Error(HOOK_SYNC_ERROR)
    }
  },
  navigation: async (session, args, id) => {
    const binding = codexBinding(session)
    if (!binding) return { title: 'Return to a prompt', detail: 'The session is not ready.' }
    if (!binding.agent.navigationAvailable)
      return {
        title: 'Return to a prompt',
        detail: 'This thread does not support native return. Start a new conversation to use it.',
      }
    return binding.navigation.run(args, id)
  },
  navigationBusy: (session) => codexBinding(session)?.navigation.blocked ?? false,
  resume: 'native',
  resumeSettings: codexResumeSettings,
  switchTurn: {
    working: (session) => codexBinding(session)?.agent.running ?? false,
    interrupt: async (session) => {
      await codexBinding(session)?.agent.interrupt()
    },
  },
  modelCatalog: codexModelCatalog,
  async nativeCapacity(model) {
    const models = await codexRuntime().models.list()
    const selected = model
      ? models.find((entry) => entry.model === model || entry.id === model)
      : models.find((entry) => entry.isDefault)
    return selected?.capacity ?? unknownCapacity('command')
  },
  continuation: codexContinuation,
  openedNativeId: (session) => codexBinding(session)?.agent.conversationId() ?? null,
  // Only a thread this session directory names: its saved choices, or the
  // transcript Bridge projected for it.
  async forgetNative(dir, id) {
    if (!fs.existsSync(choiceFile(dir, id)) && !fs.existsSync(codexTranscriptPath(dir, id))) return
    const runtime = codexRuntime()
    await forgetCodexThread(runtime.home, id, async (method, params) =>
      (await runtime.host()).rpc.request(method, params),
    )
  },
  async launch({ ws, userName, tokenId, config, settingsDir, resumeNotFound, manifest, host, signal }) {
    // A conversation's codex segment never ends in "not found": its history
    // is in the unified log, so a lost thread continues in a new one.
    if (manifest) config.noSpawnOnNotFound = false
    const codex = await createCodexSession(
      ws,
      userName,
      tokenId,
      config,
      { settingsDir, resumeThreadId: config.resumeConversationId, resumeNotFound },
      {
        runtime: codexRuntime(),
        register: host.register,
        finalizeExit: host.finalizeExit,
        recordCompactLink: host.recordCompactLink,
      },
      signal,
    )
    if (manifest && (codex.resumedOnFreshThread || codex.resumeNotFound)) {
      // The new thread has none of the segment's context: it gets the whole
      // conversation with its first turn, and the client keeps the chat.
      await restartSegmentFresh(manifest)
      codex.resumeNotFound = false
      codex.resumedOnFreshThread = false
    }
    return codex
  },
  // Codex reads the selector's levels; its top level is `xhigh`.
  switchEffort: (effort) => (effort === 'max' ? 'xhigh' : effort),
  // codex takes model and effort per turn on the same thread: both apply from
  // the next turn, never by a restart. An unsupported choice leaves a warning
  // in the chat and the session as it was.
  inPlace: { model: ['model', 'effort'], effort: ['effort'] },
  async changeSettings(session, change) {
    const binding = codexBinding(session)
    if (!binding) return { kind: 'refused', reason: 'The ChatGPT session is not ready' }
    if ('model' in change) {
      // A chat keeps its engine, so a Claude id here leaves the model unchanged.
      const next = codexModel(change.model)
      if (next) {
        const level = effectiveEffort(next, session.effort, codexRuntime().models)
        const commit = prepareCodexChoice(session, { model: next, effort: level })
        if (!commit) return { kind: 'refused', reason: choiceUnavailable }
        await binding.agent.setModel(next)
        commit()
        binding.modelChanged(next)
        session.model = next
        binding.agent.setEffort(level)
        session.effort = level ?? null
      }
      return { kind: 'applied' }
    }
    const level = codexEffort(change.effort, codexRuntime().models.known(session.model)?.reasoningEfforts)
    if (level) {
      const commit = prepareCodexChoice(session, { effort: level })
      if (!commit) return { kind: 'refused', reason: choiceUnavailable }
      binding.agent.setEffort(level)
      session.effort = level
      commit()
    } else binding.appendSystem('The selected Codex model does not support that reasoning effort.', 'warning')
    return { kind: 'applied' }
  },
}
