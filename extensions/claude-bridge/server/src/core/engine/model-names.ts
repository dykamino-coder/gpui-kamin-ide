// The name a chat shows for a model is its engine's: the display name in the
// list the engine's driver reports for the selector (engine:models). One owner
// for every place that names a model — the selector, the switch dividers the
// journal records, a reopened chat — so none of them shows an internal id
// (`gemini-4-hydrogen-medium`, `gpt-6.2-sol`) where the engine has a name.
//
// The server keeps each engine's last list it read; a read that fails later
// does not take the names away. A model of a family with effort variants is
// named by its family (the level is the chat's effort, shown beside it).
import type { AgentEngineId } from '../../shared/agent-events'
import type { EngineModel } from '../pty/engine-driver'
import { CLAUDE_MODELS } from '../pty/claude-models'

const lists = new Map<AgentEngineId, readonly EngineModel[]>([['claude', CLAUDE_MODELS]])

/** A list the engine reported; an empty one (a failed read) keeps the last. */
export function rememberEngineModels(engine: AgentEngineId, models: readonly EngineModel[]): void {
  if (models.length) lists.set(engine, models)
}

/** The engine's last reported list; null before it reported one. */
export function lastEngineModels(engine: AgentEngineId): readonly EngineModel[] | null {
  return lists.get(engine) ?? null
}

/** The engine's name of `model`; null when its list does not name it. */
export function engineModelName(engine: AgentEngineId, model: string | null | undefined): string | null {
  if (!model) return null
  const list = lists.get(engine) ?? []
  const entry =
    list.find((m) => m.model === model || m.id === model) ??
    list.find((m) => !!m.efforts && Object.values(m.efforts).includes(model))
  return entry?.displayName?.trim() || null
}

export function resetEngineModelsForTests(): void {
  lists.clear()
  lists.set('claude', CLAUDE_MODELS)
}
