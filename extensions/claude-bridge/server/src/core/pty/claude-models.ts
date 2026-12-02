// The Claude models the chat's selector offers (EngineDriver.listModels of the
// Claude driver). A resumed session can still run a model absent from this
// list; the client shows such an id as it is.
//
// Superseded versions are not offered: Opus 5.5, Sonnet 5.5 and Fable 5.2
// replace Opus 5, Sonnet 5 and Fable 5.1 outright.
import type { EngineModel } from './engine-driver'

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

export async function listClaudeModels(): Promise<EngineModel[]> {
  return CLAUDE_MODELS.map((entry) => ({ ...entry, reasoningEfforts: [...entry.reasoningEfforts] }))
}
