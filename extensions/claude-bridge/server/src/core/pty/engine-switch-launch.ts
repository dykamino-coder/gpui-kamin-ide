// What the joining engine of a switch starts with.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { SessionConfig } from '../types/pty'
import { engineDriver } from './engine-drivers'

/** The chat's effort as the joining engine takes it (its driver's scale);
 *  undefined: the engine starts on its own default. */
export function switchedEffort(effort: string | null | undefined, engine: AgentEngineId): string | undefined {
  return effort ? engineDriver(engine).switchEffort(effort) : undefined
}

/** What an engine switch keeps from the chat's launch: the client-supplied
 *  context of the chat. Not the engine's own choices (model, effort), the
 *  resume/segment placement the switch plans itself, the terminal size, nor a
 *  new chat's one-shot history cursor. */
export function engineSwitchLaunchContext(launch: SessionConfig | undefined): SessionConfig {
  if (!launch) return {}
  const keep: SessionConfig = {}
  if (launch.hookSyncFailed) keep.hookSyncFailed = true
  if (launch.codexHookProtocol) keep.codexHookProtocol = launch.codexHookProtocol
  if (launch.basePrompt !== undefined) keep.basePrompt = launch.basePrompt
  if (launch.thinkingDisplay !== undefined) keep.thinkingDisplay = launch.thinkingDisplay
  if (launch.transcriptMirrorDir !== undefined) keep.transcriptMirrorDir = launch.transcriptMirrorDir
  if (launch.extraArgs !== undefined) keep.extraArgs = launch.extraArgs
  if (launch.isSubAgent !== undefined) keep.isSubAgent = launch.isSubAgent
  if (launch.parentSessionId !== undefined) keep.parentSessionId = launch.parentSessionId
  if (launch.history?.mode === 'paged') keep.history = { mode: 'paged' } // its end is the next switch's start
  return keep
}
