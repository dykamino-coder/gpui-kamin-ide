// The selector's model entries, for any engine: each engine's list comes from
// its server driver (engine:models). An entry may stand for a model family
// whose reasoning levels are variants of its id (`efforts`): a chat on any
// variant shows the family as selected, and the Effort menu switches variants.
//
// A resumed session can still use a model absent from its engine's list;
// it is shown as it is and never changed implicitly.
import { LEGACY_ENGINE, type AgentEngine, type AgentEngineInfo, type EngineModelInfo } from '../session/engine-description.js'
import { bundledModelName, entryOf } from '../session/model-label.js'
import { CLAUDE_MODELS, previousClaudeFamily } from './claude-models.js'

export interface ModelOption {
  value: string
  icon: string
  name: string
  description: string
  retired?: boolean
}

/** The list of `engine`: its server's reply, else the legacy engine's own (no
 *  chat connected yet: the pick is remembered for the next chat). */
export function modelsOf(engine: AgentEngine, listed: readonly EngineModelInfo[] | undefined): readonly EngineModelInfo[] {
  return listed ?? (engine === LEGACY_ENGINE ? CLAUDE_MODELS : [])
}

/** Level names as the Effort menu shows them. */
const LEVEL_NAMES: Record<string, string> = { xhigh: 'Extra high' }

/** What a model entry says about the model: its own description, else what is
 *  known of it (the engine's default, its reasoning levels). */
function modelDescription(entry: EngineModelInfo, engine: AgentEngineInfo): string {
  if (entry.description) return entry.description
  const levels = (entry.reasoningEfforts ?? []).map(level => LEVEL_NAMES[level] ?? level[0]!.toUpperCase() + level.slice(1))
  const parts = [
    ...(entry.isDefault ? [`Default ${engine.name} model`] : []),
    ...(levels.length ? [`${levels.join(', ')} effort`] : []),
  ]
  return parts.join(' · ') || `${engine.name} model`
}

export function modelOption(entry: EngineModelInfo, engine: AgentEngineInfo): ModelOption {
  return {
    value: entry.model,
    icon: entry.icon ?? engine.icon,
    name: entry.displayName?.trim() || bundledModelName(engine.id, entry.model) || entry.model,
    description: modelDescription(entry, engine),
  }
}

// Menu priority only. Keep provider order within a tier and for unknown models.
const families = new Map<string, readonly string[][]>([
  ['claude', [['opus'], ['fable'], ['sonnet'], ['haiku']]],
  ['codex', [['sol'], ['astra', 'gpt'], ['terra', 'mini'], ['luna', 'nano']]],
  ['antigravity', [['neon'], ['carbon', 'argon'], ['hydrogen', 'flash'], ['flash-lite']]],
])

function menuTier(engine: string, model: string): number {
  const family = /^gpt-\d+(?:\.\d+)?$/.test(model) ? 'gpt'
    : /^(?:claude-|gpt-[\d.]+-|gemini-[\d.]+-)(flash-lite|[a-z]+)(?:-|$)/.exec(model)?.[1]
  const tier = family ? families.get(engine)?.findIndex(group => group.includes(family)) : undefined
  return tier == null || tier < 0 ? 4 : tier
}

// Older catalogs can name an alias only in the label or in the provider id.
function retiredFamily(entry: EngineModelInfo) {
  return previousClaudeFamily(entry.model) ?? previousClaudeFamily(entry.id) ?? previousClaudeFamily(entry.displayName)
}

export function modelOptions(models: readonly EngineModelInfo[], engine: AgentEngineInfo): ModelOption[] {
  return models.filter(m => typeof m.model === 'string' && m.model && !retiredFamily(m))
    .sort((a, b) => menuTier(engine.id, a.model) - menuTier(engine.id, b.model))
    .map(m => modelOption(m, engine))
}

/** The selected entry of a chat: its model's entry, or the id as it is. */
export function selectedOption(modelId: string | null | undefined, models: readonly EngineModelInfo[], engine: AgentEngineInfo): ModelOption {
  // During a switch the trigger still names the running model. Never advertise
  // a retired version there, even if the server still has its catalog entry.
  const entry = modelId ? entryOf(modelId, models) : undefined
  const retired = previousClaudeFamily(modelId ?? undefined) ?? (entry && retiredFamily(entry))
  if (modelId && retired) return { value: modelId, icon: engine.icon, name: retired, description: '', retired: true }
  if (entry) return modelOption(entry, engine)
  return {
    value: modelId || '',
    icon: modelId ? 'fa-circle-question' : engine.icon,
    name: modelId ? bundledModelName(engine.id, modelId) ?? modelId : engine.name,
    description: modelId ? 'Current session model; select another model to change it' : `${engine.name} default model`,
  }
}

/** The model a pick of `entry` sends: the variant at the chat's `level` when
 *  the entry has one, so a change of model keeps the level. */
export function pickedModel(entry: EngineModelInfo, level: string | null | undefined): string {
  return (level && entry.efforts?.[level]) || entry.model
}

export type ModelSelection =
  | { kind: 'change'; model: string }
  | { kind: 'switch'; engine: AgentEngine; model: string }
  | { kind: 'new-chat'; engine: AgentEngine; model: string }
  | { kind: 'remember'; model: string }

/** What picking `model` of `engine`'s group does in a tab running `tabEngine`
 *  (no tab → remember a pick of the legacy engine for the next chat; a pick of
 *  another engine opens a chat on it). */
export function planModelSelection(tabEngine: AgentEngine | null, model: string, engine: AgentEngine): ModelSelection {
  if (tabEngine === null) return engine === LEGACY_ENGINE ? { kind: 'remember', model } : { kind: 'new-chat', engine, model }
  return engine === tabEngine ? { kind: 'change', model } : { kind: 'switch', engine, model }
}
