// The selector's model entries, for any engine: each engine's list comes from
// its server driver (engine:models). An entry may stand for a model family
// whose reasoning levels are variants of its id (`efforts`): a chat on any
// variant shows the family as selected, and the Effort menu switches variants.
//
// A resumed session can still use a model absent from its engine's list;
// it is shown as it is and never changed implicitly.
import { LEGACY_ENGINE, type AgentEngine, type AgentEngineInfo, type CodexModelInfo } from '../../shared/types'

/** The model of a chat on the legacy engine that names none. */
export const DEFAULT_MODEL_ID = 'claude-opus-5-5'

export interface ModelOption {
  value: string
  icon: string
  name: string
  description: string
}

export type ModelEngine = AgentEngine

/** The legacy engine's list until its server lists it (no chat connected yet:
 *  the pick is remembered for the next chat). */
export const FALLBACK_MODELS: readonly CodexModelInfo[] = [
  ['claude-opus-5-5', 'Opus 5.5', 'fa-gem', 'Default for new sessions, 1M-token context'],
  ['claude-sonnet-5-5', 'Sonnet 5.5', 'fa-feather', 'Latest Sonnet, 1M-token context'],
  ['claude-haiku-5-5', 'Haiku 5.5', 'fa-bolt', 'Fastest, 1M-token context'],
  ['claude-fable-5-2', 'Fable 5.2', 'fa-book-open', 'Complex, long-running work, 1M-token context; access depends on account'],
].map(([id, displayName, icon, description]) => ({
  id: id!,
  model: id!,
  displayName: displayName!,
  description: description!,
  icon,
  isDefault: id === DEFAULT_MODEL_ID,
  defaultReasoningEffort: 'high',
  reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  capacity: {
    windowTokens: 1_000_000,
    reserveTokens: 20_000,
    requestInputLimitTokens: null,
    compact: 'command',
    automaticCompaction: 'unproven',
    source: 'catalog',
  },
}))

/** The list of `engine`: its server's reply, else the legacy fallback. */
export function modelsOf(engine: AgentEngine, listed: readonly CodexModelInfo[] | undefined): readonly CodexModelInfo[] {
  return listed ?? (engine === LEGACY_ENGINE ? FALLBACK_MODELS : [])
}

/** The model the chat's own history last answered on. A dormant chat (its CLI
 *  not started) has no connection to report its model, and showing the
 *  engine's default for it named a model the chat never used. */
export function historyModel(entries: readonly { type?: string; message?: { model?: string } }[] | undefined): string | undefined {
  if (!entries) return undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    const model = entry.type === 'assistant' ? entry.message?.model : undefined
    if (model && model !== '<synthetic>') return model
  }
  return undefined
}

/** The entry `modelId` belongs to: the entry itself or one of its variants. */
export function entryOf(modelId: string, models: readonly CodexModelInfo[]): CodexModelInfo | undefined {
  return models.find(m => m.model === modelId || m.id === modelId) ??
    models.find(m => !!m.efforts && Object.values(m.efforts).includes(modelId))
}

/** Level names as the Effort menu shows them. */
const LEVEL_NAMES: Record<string, string> = { xhigh: 'Extra high' }

/** What a model entry says about the model: its own description, else what is
 *  known of it (the engine's default, its reasoning levels). */
function modelDescription(entry: CodexModelInfo, engine: AgentEngineInfo): string {
  if (entry.description) return entry.description
  const levels = (entry.reasoningEfforts ?? []).map(level => LEVEL_NAMES[level] ?? level[0]!.toUpperCase() + level.slice(1))
  const parts = [
    ...(entry.isDefault ? [`Default ${engine.name} model`] : []),
    ...(levels.length ? [`${levels.join(', ')} effort`] : []),
  ]
  return parts.join(' · ') || `${engine.name} model`
}

export function modelOption(entry: CodexModelInfo, engine: AgentEngineInfo): ModelOption {
  return {
    value: entry.model,
    icon: entry.icon ?? engine.icon,
    name: entry.displayName || entry.model,
    description: modelDescription(entry, engine),
  }
}

export function modelOptions(models: readonly CodexModelInfo[], engine: AgentEngineInfo): ModelOption[] {
  return models.filter(m => typeof m.model === 'string' && m.model).map(m => modelOption(m, engine))
}

/** The selected entry of a chat: its model's entry, or the id as it is. */
export function selectedOption(modelId: string | null | undefined, models: readonly CodexModelInfo[], engine: AgentEngineInfo): ModelOption {
  const entry = modelId ? entryOf(modelId, models) : undefined
  if (entry) return modelOption(entry, engine)
  return {
    value: modelId || '',
    icon: modelId ? 'fa-circle-question' : engine.icon,
    name: modelId || engine.name,
    description: modelId ? 'Current session model; select another model to change it' : `${engine.name} default model`,
  }
}

/** The model a pick of `entry` sends: the variant at the chat's `level` when
 *  the entry has one, so a change of model keeps the level. */
export function pickedModel(entry: CodexModelInfo, level: string | null | undefined): string {
  return (level && entry.efforts?.[level]) || entry.model
}

export type ModelSelection =
  | { kind: 'change'; model: string }
  | { kind: 'switch'; engine: ModelEngine; model: string }
  | { kind: 'new-chat'; engine: ModelEngine; model: string }
  | { kind: 'remember'; model: string }

/** What picking `model` of `engine`'s group does in a tab running `tabEngine`
 *  (no tab → remember a pick of the legacy engine for the next chat; a pick of
 *  another engine opens a chat on it). */
export function planModelSelection(tabEngine: ModelEngine | null, model: string, engine: ModelEngine): ModelSelection {
  if (tabEngine === null) return engine === LEGACY_ENGINE ? { kind: 'remember', model } : { kind: 'new-chat', engine, model }
  return engine === tabEngine ? { kind: 'change', model } : { kind: 'switch', engine, model }
}
