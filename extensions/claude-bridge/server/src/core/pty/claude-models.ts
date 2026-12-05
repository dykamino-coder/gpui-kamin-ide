// The Claude models the chat's selector offers (EngineDriver.listModels of the
// Claude driver). A resumed session can still run a model absent from this
// list; the client shows such an id as it is.
//
// Superseded versions are not offered: Opus 5.5, Sonnet 5.5 and Fable 5.2
// replace Opus 5, Sonnet 5 and Fable 5.1 outright.
import type { EngineModel } from './engine-driver'
import { catalogCapacity, observedCapacity, type NativeCapacity } from '../engine/native-capacity'

/** The CLI's `--effort` scale, verbatim (`claude --help`). */
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

const model = (id: string, displayName: string, icon: string, description: string, isDefault = false): EngineModel => ({
  id,
  model: id,
  displayName,
  description,
  icon,
  isDefault,
  // A Claude chat without a level runs on `--effort high` (session-env.ts).
  defaultReasoningEffort: 'high',
  reasoningEfforts: CLAUDE_EFFORTS,
  capacity: catalogCapacity({ context_window: 1_000_000, effective_context_window_percent: 100 }),
})

export const CLAUDE_MODELS: readonly EngineModel[] = Object.freeze([
  model('claude-opus-5-5', 'Opus 5.5', 'fa-gem', 'Default for new sessions, 1M-token context', true),
  model('claude-sonnet-5-5', 'Sonnet 5.5', 'fa-feather', 'Latest Sonnet, 1M-token context'),
  model('claude-haiku-5-5', 'Haiku 5.5', 'fa-bolt', 'Fastest, 1M-token context'),
  model(
    'claude-fable-5-2',
    'Fable 5.2',
    'fa-book-open',
    'Complex, long-running work, 1M-token context; access depends on account',
  ),
])

/** Runtime status wins for this exact model. Before the first turn, use the
 * same model catalog as the selector; never borrow another model's window. */
export function claudeNativeCapacity(id: string | null): NativeCapacity {
  const selected = id ?? CLAUDE_MODELS.find((entry) => entry.isDefault)!.model
  const observed = observedCapacity('claude', selected, 'command')
  if (observed.source === 'runtime') return observed
  return { ...(CLAUDE_MODELS.find((entry) => entry.model === selected)?.capacity ?? observed) }
}

export async function listClaudeModels(): Promise<EngineModel[]> {
  return CLAUDE_MODELS.map((entry) => ({ ...entry, reasoningEfforts: [...entry.reasoningEfforts] }))
}
