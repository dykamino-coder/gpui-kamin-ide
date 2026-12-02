// Models offered for new selections. A resumed session can still use a model
// absent from this list; never label it as the default or change it implicitly.
//
// Superseded versions are not offered: Opus 5.5, Sonnet 5.5 and Fable 5.2
// replace Opus 5, Sonnet 5 and Fable 5.1 outright, so listing both only asks the user to pick between a
// model and its own older build. Sessions already running on a removed model
// keep it — `selectedModelOption` renders any unknown id as-is.
import type { AgentEngine, CodexModelInfo } from '../../shared/types'

export const DEFAULT_MODEL_ID = 'claude-opus-5-5'

export interface ModelOption {
  value: string
  icon: string
  name: string
  description: string
}

export const MODEL_OPTIONS: readonly ModelOption[] = [
  { value: 'claude-opus-5-5', icon: 'fa-gem', name: 'Opus 5.5', description: 'Default for new sessions, 1M-token context' },
  { value: 'claude-sonnet-5-5', icon: 'fa-feather', name: 'Sonnet 5.5', description: 'Latest Sonnet, 1M-token context' },
  { value: 'claude-haiku-5-5', icon: 'fa-bolt', name: 'Haiku 5.5', description: 'Fastest, 1M-token context' },
  { value: 'claude-fable-5-2', icon: 'fa-book-open', name: 'Fable 5.2', description: 'Complex, long-running work, 1M-token context; access depends on account' },
]

export function selectedModelOption(modelId: string | null | undefined): ModelOption {
  const id = modelId || DEFAULT_MODEL_ID
  return MODEL_OPTIONS.find(option => option.value === id) ?? {
    value: id,
    icon: 'fa-circle-question',
    name: id,
    description: 'Current session model; select another model to change it',
  }
}

// ─── GPT (ChatGPT through Codex CLI) ─────────────────────────────────────────
// Picking a model of the chat's agent changes the model in place; a model of
// the other agent continues the same chat on that agent (the server hands it
// the conversation so far).

export type ModelEngine = AgentEngine

/** Same shape as the server's codex `model/list` entry (subset used here). */
export interface GptModel {
  model: string
  displayName: string
  description: string
  isDefault: boolean
}

export const GPT_ICON = 'fa-robot'

export function gptModelOptions(models: readonly GptModel[]): ModelOption[] {
  return models
    .filter(m => typeof m.model === 'string' && m.model)
    .map(m => ({
      value: m.model,
      icon: GPT_ICON,
      name: m.displayName || m.model,
      description: m.description || (m.isDefault ? 'Default ChatGPT model' : 'ChatGPT model'),
    }))
}

/** A Claude model id is the only thing that marks a model as Claude's. Only
 *  for the Claude and GPT groups: Antigravity lists Claude ids too, so its
 *  group names its engine itself. */
export function engineOfModel(modelId: string): ModelEngine {
  return /^claude/i.test(modelId) ? 'claude' : 'codex'
}

// ─── Antigravity (agy CLI) ───────────────────────────────────────────────────
// The server lists one entry per model family (engine:models); the family's
// effort levels are variants of its id (`<family>-<level>`) the Effort menu
// switches, so a chat on any variant shows its family as selected.

export const AGY_ICON = 'fa-rocket'

const AGY_LEVEL = /-(low|medium|high|xhigh|max)$/

/** The entry of `models` whose family `modelId` belongs to. */
export function agyEntryOf(modelId: string, models: readonly CodexModelInfo[]): CodexModelInfo | undefined {
  return models.find(m => m.model === modelId || m.id === modelId) ??
    models.find(m => AGY_LEVEL.test(modelId) && modelId.replace(AGY_LEVEL, '') === m.id)
}

export function agyModelOptions(models: readonly CodexModelInfo[]): ModelOption[] {
  return models
    .filter(m => typeof m.model === 'string' && m.model)
    .map(m => ({
      value: m.model,
      icon: AGY_ICON,
      name: m.displayName || m.model,
      description: m.description || (m.isDefault ? 'Default Antigravity model' : 'Antigravity model'),
    }))
}

/** The option of the family `modelId` belongs to; undefined: not listed. */
export function agyOptionOf(modelId: string, models: readonly CodexModelInfo[]): ModelOption | undefined {
  const entry = agyEntryOf(modelId, models)
  return entry ? agyModelOptions([entry])[0] : undefined
}

/** The selected entry of an Antigravity chat: its family, or the id as-is. */
export function selectedAgyOption(modelId: string | null | undefined, models: readonly CodexModelInfo[]): ModelOption {
  return (modelId ? agyOptionOf(modelId, models) : undefined) ?? {
    value: modelId || '',
    icon: AGY_ICON,
    name: modelId || 'Antigravity',
    description: modelId ? 'Current Antigravity model' : 'Antigravity default model',
  }
}

export type ModelSelection =
  | { kind: 'change'; model: string }
  | { kind: 'switch'; engine: ModelEngine; model: string }
  | { kind: 'new-chat'; engine: ModelEngine; model: string }
  | { kind: 'remember'; model: string }

/** What picking `model` of `engine`'s group does in a tab running `tabEngine`
 *  (no tab → remember the Claude pick for the next chat; a pick of another
 *  engine still opens a chat on it). */
export function planModelSelection(
  tabEngine: ModelEngine | null,
  model: string,
  engine: ModelEngine = engineOfModel(model),
): ModelSelection {
  if (tabEngine === null) return engine === 'claude' ? { kind: 'remember', model } : { kind: 'new-chat', engine, model }
  return engine === tabEngine ? { kind: 'change', model } : { kind: 'switch', engine, model }
}

/** The selected entry of a codex chat: its GPT model, or the id as-is. */
export function selectedGptOption(modelId: string | null | undefined, gpt: readonly ModelOption[]): ModelOption {
  const found = modelId ? gpt.find(option => option.value === modelId) : undefined
  return found ?? {
    value: modelId || '',
    icon: GPT_ICON,
    name: modelId || 'ChatGPT',
    description: modelId ? 'Current GPT model' : 'ChatGPT default model',
  }
}