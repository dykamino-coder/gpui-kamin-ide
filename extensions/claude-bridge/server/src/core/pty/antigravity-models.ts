// Antigravity models and reasoning effort. agy names an effort variant of a
// model family in the model id itself (`<family>-<level>`, the list of
// `agy models`), and its `--effort` only selects such a variant: the two flags
// conflict when they disagree (agy 1.5.20). Bridge therefore passes only
// `--model <variant>`, and the chat's effort is the level of its model id.
import { sessionCliControl } from './session-cli-control'
import { loadAntigravityModels, type AgyModel } from './antigravity-catalog'
import { loadAntigravityDefaultModel } from './antigravity-default-model'
import type { EngineModel, SettingsChange, SettingsOutcome } from './engine-driver'
import type { PtySession } from '../types/pty'

export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/** The family and level of a model id; null: a model without effort variants. */
export function agyEffortOf(model: string): { family: string; level: string } | null {
  const match = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model)
  return match ? { family: match[1]!, level: match[2]! } : null
}

/** The variant of `model`'s family at `level`; null: the list has none. */
export function agyVariant(models: readonly AgyModel[], model: string, level: string): string | null {
  const own = agyEffortOf(model)
  if (!own) return null
  const id = `${own.family}-${level}`
  return models.some((m) => m.id === id) ? id : null
}

const refused = (reason: string): SettingsOutcome => ({ kind: 'refused', reason })

/** The selector list: one entry per model family, its effort variants as
 *  levels (`agy models` names a variant `<Family> (<Level>)`). The entry's
 *  model is the default model when it is of the family, else its medium (or
 *  first) variant. */
export function agyModelEntries(models: readonly AgyModel[], defaultModel: string | undefined): EngineModel[] {
  const families = new Map<string, { name: string; variants: Map<string, string> }>()
  for (const m of models) {
    const effort = agyEffortOf(m.id)
    const family = effort?.family ?? m.id
    const entry = families.get(family) ?? { name: m.name.replace(/\s*\([^()]*\)\s*$/, ''), variants: new Map() }
    if (!effort) entry.name = m.name
    entry.variants.set(effort?.level ?? '', m.id)
    families.set(family, entry)
  }
  return [...families].map(([family, { name, variants }]) => {
    const levels = AGY_EFFORTS.filter((level) => variants.has(level))
    const own = defaultModel && [...variants.values()].includes(defaultModel) ? defaultModel : undefined
    const model = own ?? variants.get('') ?? variants.get('medium') ?? variants.get(levels[0] ?? '') ?? family
    return {
      id: family,
      model,
      displayName: name,
      description: '',
      isDefault: !!own,
      defaultReasoningEffort: agyEffortOf(model)?.level ?? null,
      reasoningEfforts: [...levels],
      // Every level is a variant id; a family without variants has none.
      efforts: Object.fromEntries(levels.map((level) => [level, variants.get(level)!])),
    }
  })
}

/** EngineDriver.listModels of the Antigravity driver. */
export async function listAntigravityModels(): Promise<EngineModel[]> {
  const [models, defaultModel] = await Promise.all([
    loadAntigravityModels(),
    loadAntigravityDefaultModel().catch(() => undefined),
  ])
  return agyModelEntries(models, defaultModel)
}

/** The Antigravity driver's model and effort change (antigravity-launch.ts). */
export async function changeAntigravitySettings(
  session: PtySession,
  change: SettingsChange,
  write: (text: string) => boolean,
): Promise<SettingsOutcome> {
  const inTurn = sessionCliControl(session)?.liveWork() === 'turn'
  if ('model' in change) {
    // agy's live `/model` also saves the pick as the default model of its home
    // (changelog 1.1.22), and Bridge runs one home for every chat of the
    // server: the chat's agy restarts with --model instead. A restart would
    // kill a running turn, so it waits for the turn to end.
    if (inTurn) return refused('Antigravity changes the model between turns: wait for this turn to end.')
    return { kind: 'restart', model: change.model, effort: agyEffortOf(change.model)?.level ?? null }
  }
  const level = change.effort
  if (!(AGY_EFFORTS as readonly string[]).includes(level))
    return refused(`Unsupported effort level: ${level.slice(0, 32)}`)
  const model = session.model
  let variant: string | null = null
  if (model) {
    const models = await loadAntigravityModels().catch(() => null)
    if (!models) return refused('The Antigravity model list is unavailable; try again.')
    variant = agyVariant(models, model, level)
    if (!variant) return refused(`The Antigravity model ${model} does not offer ${level} effort.`)
  }
  const applied = (): SettingsOutcome => {
    if (variant) session.model = variant
    session.effort = level
    return { kind: 'applied' }
  }
  // The user's own `/effort` went to agy with the message: only Bridge follows.
  if (change.typed) return applied()
  if (variant === model && session.effort === level) return { kind: 'applied' }
  // agy ≥ 1.1.5 switches the variant in place with `/effort <level>`. Typed
  // input during a turn is not known to wait for it, so a change waits too.
  if (inTurn) return refused('Antigravity changes the effort between turns: wait for this turn to end.')
  if (session.cliConversationId && !session.isRestarting && write(`\x15/effort ${level}\r`)) return applied()
  // No conversation yet (agy may still be starting, nothing to lose) or a dead
  // CLI: the level is a launch flag — the variant id. For agy's own default
  // model, not known yet, the restarted agy keeps the level until its status
  // line names the model (antigravity-launch.ts applyPendingEffort).
  return { kind: 'restart', model: variant, effort: level }
}
